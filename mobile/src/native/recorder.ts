// Voice input on the iPhone: 16 kHz mono 16-bit linear PCM (what the server's speech-to-text takes).
// With the mic button streamed (onPcm), expo-audio's live microphone stream delivers it piece by piece while he
// talks, and the same pieces make the WAV kept as a backup. Without the stream (an app built before expo-audio had
// it), the old way: record a WAV file and read it back as base64 for `ask_audio`. The web uses recorder.web.ts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { requireNativeModule } from 'expo';
import {
  AudioQuality,
  IOSOutputFormat,
  type RecordingOptions,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { File } from 'expo-file-system';

export type Recording = { base64: string; seconds: number; streamed?: boolean };
export type OnPcm = (pcm: string) => void; // 16 kHz mono 16-bit PCM, base64

export type RecorderApi = {
  recording: boolean;
  seconds: number;
  level: number; // 0..1, for the little level meter
  error: string;
  start: (onPcm?: OnPcm) => Promise<boolean>;
  stop: () => Promise<Recording | null>;
  cancel: () => Promise<void>;
};

export const MAX_SECONDS = 30;
const RATE = 16000;

const OPTIONS: RecordingOptions = {
  extension: '.wav',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 256000,
  isMeteringEnabled: true,
  ios: {
    extension: '.wav',
    sampleRate: 16000,
    outputFormat: IOSOutputFormat.LINEARPCM,
    audioQuality: AudioQuality.MAX,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  android: {
    // not shipped on Android; keeps the type complete
    extension: '.m4a',
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
  },
  web: {},
};

function levelFromDb(db: number | undefined): number {
  if (db === undefined || !Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, (db + 50) / 45));
}

// ---- the live microphone stream (expo-audio's AudioStream), when this build of the app has it

type StreamBuffer = { data: ArrayBuffer; sampleRate: number; channels: number };
type NativeStream = {
  start: () => Promise<void>;
  stop: () => void;
  release?: () => void;
  sampleRate: number;
  addListener: (event: 'audioStreamBuffer', fn: (b: StreamBuffer) => void) => { remove: () => void };
};

function newStream(): NativeStream | null {
  try {
    const mod = requireNativeModule('ExpoAudio') as { AudioStream?: new (o: object) => NativeStream };
    return mod.AudioStream ? new mod.AudioStream({ sampleRate: RATE, channels: 1, encoding: 'int16' }) : null;
  } catch {
    return null;
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  return out;
}

function wavBase64(chunks: Uint8Array[]): string {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const bytes = new Uint8Array(44 + len);
  const v = new DataView(bytes.buffer);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + len, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, len, true);
  let o = 44;
  for (const c of chunks) {
    bytes.set(c, o);
    o += c.length;
  }
  return toBase64(bytes);
}

type Live = { stream: NativeStream; sub: { remove: () => void }; chunks: Uint8Array[]; bytes: number; startedAt: number };

export function useRecorder(): RecorderApi {
  const recorder = useAudioRecorder(OPTIONS);
  const state = useAudioRecorderState(recorder, 80);
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const live = useRef<Live | null>(null);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [liveLevel, setLiveLevel] = useState(0);

  useEffect(() => {
    if (!active || !live.current) return;
    const t = setInterval(() => {
      const l = live.current;
      if (l) setLiveSeconds((Date.now() - l.startedAt) / 1000);
    }, 100);
    return () => clearInterval(t);
  }, [active]);

  const startLive = useCallback(async (onPcm: OnPcm): Promise<boolean> => {
    const stream = newStream();
    if (!stream) return false;
    const l: Live = { stream, sub: { remove: () => {} }, chunks: [], bytes: 0, startedAt: Date.now() };
    l.sub = stream.addListener('audioStreamBuffer', (b) => {
      if (live.current !== l || b.sampleRate !== RATE || b.channels !== 1) return;
      if (l.bytes > MAX_SECONDS * RATE * 2) return;
      const bytes = new Uint8Array(b.data.slice(0));
      l.chunks.push(bytes);
      l.bytes += bytes.length;
      onPcm(toBase64(bytes));
      const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
      let sum = 0;
      for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 32768) ** 2;
      setLiveLevel(Math.min(1, Math.sqrt(sum / Math.max(1, pcm.length)) * 6));
    });
    try {
      live.current = l;
      await stream.start();
      return true;
    } catch {
      live.current = null;
      l.sub.remove();
      stream.release?.();
      return false;
    }
  }, []);

  const endLive = useCallback((): Live | null => {
    const l = live.current;
    live.current = null;
    if (!l) return null;
    l.sub.remove();
    try {
      l.stream.stop();
    } catch {
      // already stopped
    }
    l.stream.release?.();
    setLiveSeconds(0);
    setLiveLevel(0);
    return l;
  }, []);

  const start = useCallback(
    async (onPcm?: OnPcm) => {
      if (busy.current) return false;
      busy.current = true;
      setError('');
      try {
        let perm = await getRecordingPermissionsAsync();
        if (!perm.granted) perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) {
          setError('Allow the microphone for Notch in Settings to talk to it.');
          return false;
        }
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        if (onPcm && (await startLive(onPcm))) {
          setActive(true);
          return true;
        }
        await recorder.prepareToRecordAsync();
        recorder.record({ forDuration: MAX_SECONDS + 1 });
        setActive(true);
        return true;
      } catch (e) {
        setError("Couldn't start the microphone.");
        return false;
      } finally {
        busy.current = false;
      }
    },
    [recorder, startLive],
  );

  const finish = useCallback(async (): Promise<string | null> => {
    setActive(false);
    try {
      await recorder.stop();
    } catch {
      // already stopped
    }
    // back to playback mode so spoken replies use the loudspeaker, not the earpiece
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    return recorder.uri;
  }, [recorder]);

  const stop = useCallback(async (): Promise<Recording | null> => {
    const l = endLive();
    if (l) {
      setActive(false);
      setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
      if (!l.bytes) return null;
      return { base64: wavBase64(l.chunks), seconds: l.bytes / (RATE * 2), streamed: true };
    }
    const seconds = (recorder.currentTime || state.durationMillis / 1000) || 0;
    const uri = await finish();
    if (!uri) return null;
    try {
      const file = new File(uri);
      const base64 = await file.base64();
      try {
        file.delete();
      } catch {
        // the system cleans the cache anyway
      }
      return { base64, seconds };
    } catch {
      setError("Couldn't read the recording.");
      return null;
    }
  }, [endLive, finish, recorder, state.durationMillis]);

  const cancel = useCallback(async () => {
    if (endLive()) {
      setActive(false);
      setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
      return;
    }
    const uri = await finish();
    if (uri) {
      try {
        new File(uri).delete();
      } catch {
        // ignore
      }
    }
  }, [endLive, finish]);

  const streaming = active && !!live.current;
  return {
    recording: active,
    seconds: active ? (streaming ? liveSeconds : state.durationMillis / 1000) : 0,
    level: active ? (streaming ? liveLevel : levelFromDb(state.metering)) : 0,
    error,
    start,
    stop,
    cancel,
  };
}

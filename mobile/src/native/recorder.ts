// Voice input on the iPhone: 16 kHz mono 16-bit linear PCM in a WAV file (what the server's speech-to-text takes),
// read back as base64 for `ask_audio`. The web preview uses recorder.web.ts instead.
import { useCallback, useRef, useState } from 'react';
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

export type Recording = { base64: string; seconds: number };

export type RecorderApi = {
  recording: boolean;
  seconds: number;
  level: number; // 0..1, for the little level meter
  error: string;
  start: () => Promise<boolean>;
  stop: () => Promise<Recording | null>;
  cancel: () => Promise<void>;
};

export const MAX_SECONDS = 30;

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

export function useRecorder(): RecorderApi {
  const recorder = useAudioRecorder(OPTIONS);
  const state = useAudioRecorderState(recorder, 80);
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);

  const start = useCallback(async () => {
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
  }, [recorder]);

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
  }, [finish, recorder, state.durationMillis]);

  const cancel = useCallback(async () => {
    const uri = await finish();
    if (uri) {
      try {
        new File(uri).delete();
      } catch {
        // ignore
      }
    }
  }, [finish]);

  return {
    recording: active,
    seconds: active ? state.durationMillis / 1000 : 0,
    level: active ? levelFromDb(state.metering) : 0,
    error,
    start,
    stop,
    cancel,
  };
}

// Web preview: record from the browser microphone and encode the same 16 kHz mono 16-bit WAV as the iPhone does.
import { useCallback, useEffect, useRef, useState } from 'react';

export type Recording = { base64: string; seconds: number; streamed?: boolean };
export type OnPcm = (pcm: string) => void; // 16 kHz mono 16-bit PCM, base64

export type RecorderApi = {
  recording: boolean;
  seconds: number;
  level: number;
  error: string;
  start: (onPcm?: OnPcm) => Promise<boolean>;
  stop: () => Promise<Recording | null>;
  cancel: () => Promise<void>;
};

export const MAX_SECONDS = 30;
const RATE = 16000;

type Session = {
  stream: MediaStream;
  ctx: AudioContext;
  node: ScriptProcessorNode;
  source: MediaStreamAudioSourceNode;
  chunks: Float32Array[];
  startedAt: number;
  streamed: boolean;
};

function pcmBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

function downsample(chunks: Float32Array[], from: number): Int16Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const input = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    input.set(c, o);
    o += c.length;
  }
  const ratio = from / RATE;
  const length = Math.floor(total / ratio);
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const startIdx = Math.floor(i * ratio);
    const endIdx = Math.min(total, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = startIdx; j < endIdx; j++) sum += input[j];
    const v = endIdx > startIdx ? sum / (endIdx - startIdx) : 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  return out;
}

function wavBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(bytes.buffer);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  str(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i], true);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

export function useRecorder(): RecorderApi {
  const session = useRef<Session | null>(null);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => {
      const s = session.current;
      if (s) setSeconds((performance.now() - s.startedAt) / 1000);
    }, 100);
    return () => clearInterval(t);
  }, [recording]);

  const teardown = useCallback(() => {
    const s = session.current;
    session.current = null;
    setRecording(false);
    setLevel(0);
    setSeconds(0);
    if (!s) return null;
    try {
      s.node.disconnect();
      s.source.disconnect();
    } catch {
      // ignore
    }
    s.stream.getTracks().forEach((t) => t.stop());
    s.ctx.close().catch(() => {});
    return s;
  }, []);

  const start = useCallback(async (onPcm?: OnPcm) => {
    setError('');
    if (session.current) return true;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't use the microphone.");
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const s: Session = { stream, ctx, node, source, chunks: [], startedAt: performance.now(), streamed: !!onPcm };
      let carry = new Float32Array(0); // samples left over between pieces (the rate rarely divides evenly)
      node.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        s.chunks.push(new Float32Array(data));
        if (onPcm) {
          const all = new Float32Array(carry.length + data.length);
          all.set(carry);
          all.set(data, carry.length);
          const ratio = ctx.sampleRate / RATE;
          const used = Math.floor(Math.floor(all.length / ratio) * ratio);
          if (used > 0) onPcm(pcmBase64(downsample([all.subarray(0, used)], ctx.sampleRate)));
          carry = all.slice(used);
        }
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = Math.sqrt(sum / data.length);
        setLevel(Math.min(1, rms * 6));
      };
      source.connect(node);
      node.connect(ctx.destination);
      session.current = s;
      setRecording(true);
      return true;
    } catch {
      setError("Couldn't use the microphone. Allow it for this page and try again.");
      return false;
    }
  }, []);

  const stop = useCallback(async () => {
    const s = teardown();
    if (!s) return null;
    const pcm = downsample(s.chunks, s.ctx.sampleRate);
    return { base64: wavBase64(pcm), seconds: pcm.length / RATE, streamed: s.streamed };
  }, [teardown]);

  const cancel = useCallback(async () => {
    teardown();
  }, [teardown]);

  return { recording, seconds, level, error, start, stop, cancel };
}

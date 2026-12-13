// Plays a voice sample (base64 mp3 from the server) for the voice picker: written to a cache file, played with
// expo-audio. One at a time; starting one stops the last. Web: samplePlayer.web.ts.
import { Platform } from 'react-native';
import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { File, Paths } from 'expo-file-system';

let player: AudioPlayer | null = null;
let sub: { remove: () => void } | null = null;
let file: File | null = null;
let sessionReady = false;
let seq = 0;

/** Stops whatever sample is playing and frees it. */
export function stopSample() {
  seq++;
  sub?.remove();
  sub = null;
  if (player) {
    try {
      player.pause();
      player.remove();
    } catch {
      // already released
    }
  }
  player = null;
  if (file) {
    try {
      if (file.exists) file.delete();
    } catch {
      // the OS cleans the cache anyway
    }
  }
  file = null;
}

/** Plays it; `onEnd` runs when it finishes or fails (not when stopSample() stops it). */
export async function playSample(base64: string, _mime: string, onEnd: () => void): Promise<boolean> {
  stopSample();
  const mine = seq;
  try {
    if (!sessionReady && Platform.OS === 'ios') {
      sessionReady = true;
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
    }
    const f = new File(Paths.cache, `voice-sample-${Date.now().toString(36)}.mp3`);
    f.create();
    await f.write(base64, { encoding: 'base64' });
    if (mine !== seq) {
      f.delete();
      return false;
    }
    file = f;
    const p = createAudioPlayer({ uri: f.uri });
    player = p;
    sub = p.addListener('playbackStatusUpdate', (st) => {
      if (st.didJustFinish && player === p) {
        stopSample();
        onEnd();
      }
    });
    p.play();
    return true;
  } catch {
    if (mine === seq) stopSample();
    return false;
  }
}

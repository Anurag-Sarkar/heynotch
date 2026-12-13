// "Speak replies": read Notch's answers aloud on the phone (expo-speech; the browser's voice on web).
import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import { setAudioModeAsync } from 'expo-audio';
import { settings } from '../store/settings';

let sessionReady = false;

export function speakReply(text: string) {
  if (!settings.get().speakReplies || !text.trim()) return;
  if (!sessionReady && Platform.OS === 'ios') {
    sessionReady = true;
    // play even with the ring switch on silent
    setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
  }
  Speech.stop();
  Speech.speak(text, { rate: 1 });
}

export function stopSpeaking() {
  Speech.stop();
}

// Light haptics on send / receive, switchable in Settings. No-ops on the web preview.
import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import { settings } from '../store/settings';

const enabled = () => Platform.OS !== 'web' && settings.get().haptics;

export function tap() {
  if (enabled()) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

export function send() {
  if (enabled()) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
}

export function receive() {
  if (enabled()) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
}

export function warn() {
  if (enabled()) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
}

export function select() {
  if (enabled()) Haptics.selectionAsync().catch(() => {});
}

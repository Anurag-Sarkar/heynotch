// App preferences, kept on the phone.
import { getItem, setItem } from '../native/storage';
import { createStore, useStore } from './store';

export type Appearance = 'system' | 'light' | 'dark';

export type Settings = {
  appearance: Appearance;
  speakReplies: boolean;
  haptics: boolean;
};

const KEY = 'notch.settings';
const defaults: Settings = { appearance: 'system', speakReplies: false, haptics: true };

export const settings = createStore<Settings>(defaults);

export async function loadSettings() {
  const raw = await getItem(KEY);
  if (!raw) return;
  try {
    settings.set({ ...defaults, ...JSON.parse(raw) });
  } catch {
    // keep defaults
  }
}

export function updateSettings(patch: Partial<Settings>) {
  settings.set((s) => ({ ...s, ...patch }));
  setItem(KEY, JSON.stringify(settings.get())).catch(() => {});
}

export const useSettings = () => useStore(settings);

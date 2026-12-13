// Small things this phone remembers by itself: alerts you dismissed (so they stay gone if an older server keeps
// sending them) and the day you put the morning brief away.
import { getItem, setItem } from '../native/storage';
import { createStore, useStore } from './store';

const DISMISSED = 'notch.dismissedAlerts';
const BRIEF = 'notch.briefDismissed';
const MAX = 300;

export const dismissedAlerts = createStore<string[]>([]);
/** The brief's `date` that was dismissed ('' = none). */
export const briefDismissed = createStore<string>('');
export const useBriefDismissed = () => useStore(briefDismissed);

export async function loadLocal() {
  const [d, b] = await Promise.all([getItem(DISMISSED), getItem(BRIEF)]);
  if (d) {
    try {
      const list = JSON.parse(d);
      if (Array.isArray(list)) dismissedAlerts.set(list.map(String).slice(-MAX));
    } catch {
      // ignore
    }
  }
  if (b) briefDismissed.set(b);
}

export function isDismissed(id: string): boolean {
  return dismissedAlerts.get().includes(id);
}

export function markDismissed(id: string) {
  if (isDismissed(id)) return;
  dismissedAlerts.set((l) => [...l, id].slice(-MAX));
  setItem(DISMISSED, JSON.stringify(dismissedAlerts.get())).catch(() => {});
}

export function dismissBriefFor(date: string) {
  briefDismissed.set(date);
  setItem(BRIEF, date).catch(() => {});
}

// When Home's alerts were last looked at, kept on the phone. Alerts newer than this are "new".
import { getItem, setItem } from '../native/storage';
import { createStore, useStore } from './store';

const KEY = 'notch.alertsSeen';

/** ms of the newest alert seen on Home; null = never looked (fresh install). */
export const alertsSeen = createStore<number | null>(null);
export const useAlertsSeen = () => useStore(alertsSeen);

export async function loadSeen() {
  const raw = await getItem(KEY);
  const n = Number(raw);
  if (raw && Number.isFinite(n) && n > 0) alertsSeen.set(n);
}

export function markAlertsSeen(ms: number) {
  if (!ms || ms <= (alertsSeen.get() ?? 0)) return;
  alertsSeen.set(ms);
  setItem(KEY, String(ms)).catch(() => {});
}

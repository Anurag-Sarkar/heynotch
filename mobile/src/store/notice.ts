// One short line at the bottom of the screen for a few seconds: what happened after a tap ("Sent to Priya",
// "Couldn't cancel the reminder"). The newest replaces the last.
import { createStore, useStore } from './store';

export type Notice = { id: number; text: string; tone: 'info' | 'error' };

export const notices = createStore<Notice | null>(null);
export const useNotice = () => useStore(notices);

let n = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export function showNotice(text: string, tone: Notice['tone'] = 'info', ms = 3600) {
  const t = text.trim();
  if (!t) return;
  clearTimeout(timer);
  const id = ++n;
  notices.set({ id, text: t, tone });
  timer = setTimeout(() => {
    if (notices.get()?.id === id) notices.set(null);
  }, ms);
}

export function hideNotice() {
  clearTimeout(timer);
  notices.set(null);
}

// How Notch tells you: pop-ups for this device, and the per-source rules (Settings > How Notch tells you).
// The server decides which devices get a pop-up ("popup" arrives only where it should show); this file shows it as
// an in-app banner (components/PopupBanner.tsx) or, in a hidden browser tab that allows it, a browser notification.
// A phone with Notch in the background gets nothing here: that would need a push service, which Notch doesn't use.
import { Platform } from 'react-native';
import { connection } from './connection';
import { showNotice } from './store/notice';
import { createStore, useStore } from './store/store';

// ---- Pop-ups ----

export type Popup = {
  id: string;
  kind: string;
  source: string;
  app: string;
  title: string;
  text: string;
  computer: string;
};

const SHOW_MS = 6000;
const MAX_WAITING = 3; // a burst: show the newest few, one after another

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The pop-up on screen now (null = none). */
export const popupNow = createStore<Popup | null>(null);
export const usePopup = () => useStore(popupNow);

let waiting: Popup[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

function showNext() {
  clearTimeout(timer);
  const next = waiting.shift() ?? null;
  popupNow.set(next);
  if (next) timer = setTimeout(showNext, SHOW_MS);
}

/** Hides the one on screen; the next waiting one (if any) follows. */
export function dismissPopup() {
  showNext();
}

/** Hides it and forgets the rest (the user went to Alerts, where they all are). */
export function clearPopups() {
  waiting = [];
  showNext();
}

function browserNotify(p: Popup): boolean {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || !document.hidden) return false;
  const N = (globalThis as any).Notification;
  if (!N || N.permission !== 'granted') return false;
  try {
    const n = new N(p.app || 'Notch', { body: p.title + (p.text ? ' — ' + p.text : ''), tag: p.id || undefined });
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore
      }
      n.close?.();
    };
    return true;
  } catch {
    return false;
  }
}

connection.on('popup', (msg) => {
  const p: Popup = {
    id: str(msg.id),
    kind: str(msg.kind),
    source: str(msg.source),
    app: str(msg.app) || 'Notch',
    title: str(msg.title),
    text: str(msg.text),
    computer: str(msg.computer),
  };
  if (!p.title && !p.text) return;
  if (browserNotify(p)) return;
  const cur = popupNow.get();
  if (p.id && (cur?.id === p.id || waiting.some((w) => w.id === p.id))) return;
  if (!cur) {
    waiting = [p];
    showNext();
    return;
  }
  waiting = [...waiting, p].slice(-MAX_WAITING);
});

// ---- Rules ----

export type PopupMode = 'all' | 'active' | 'off';

export type NotifySource = {
  key: string;
  label: string;
  sub: string;
  kind: 'builtin' | 'app';
  speak: boolean;
  popup: PopupMode;
};

/** sources: null until the server answers. unsupported: asked and never answered (an older server). */
export const notifyRules = createStore<{ sources: NotifySource[] | null; unsupported: boolean }>({
  sources: null,
  unsupported: false,
});
export const useNotifyRules = () => useStore(notifyRules);

const WAIT_MS = 8000;
const OFFLINE = "Notch isn't connected right now.";

const asMode = (v: unknown): PopupMode => (v === 'all' || v === 'active' || v === 'off' ? v : 'active');

function asSource(v: any): NotifySource {
  return {
    key: str(v.key),
    label: str(v.label) || str(v.key),
    sub: str(v.sub),
    kind: v.kind === 'app' ? 'app' : 'builtin',
    speak: !!v.speak,
    popup: asMode(v.popup),
  };
}

let waitTimer: ReturnType<typeof setTimeout> | undefined;

connection.on('notifyRules', (msg) => {
  clearTimeout(waitTimer);
  if (Array.isArray(msg.sources)) {
    const sources = msg.sources.filter((v: any) => v && typeof v === 'object' && v.key).map(asSource);
    notifyRules.set({ sources, unsupported: false });
  } else {
    notifyRules.set((r) => ({ ...r, unsupported: false }));
    if (msg.error) connection.send({ type: 'notify_rules' }); // undo what was shown ahead of the reply
  }
  if (msg.error) showNotice(str(msg.error), 'error');
});

/** Asks for the rules (Settings shows them). No answer in ~8 s and nothing known: the section hides. */
export function loadNotifyRules() {
  if (!connection.send({ type: 'notify_rules' })) return;
  clearTimeout(waitTimer);
  waitTimer = setTimeout(() => {
    if (!notifyRules.get().sources) notifyRules.set((r) => ({ ...r, unsupported: true }));
  }, WAIT_MS);
}

/** Changes one source. Shown at once; the server's reply (the full list) settles it. */
export function setNotifyRule(key: string, patch: { speak?: boolean; popup?: PopupMode }) {
  const before = notifyRules.get();
  if (!connection.send({ type: 'notify_rule_set', key, ...patch })) {
    showNotice(OFFLINE, 'error');
    return;
  }
  if (before.sources) {
    notifyRules.set({ ...before, sources: before.sources.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  }
}

// ---- This browser's permission (web only) ----

export type BrowserPermission = 'unsupported' | 'default' | 'granted' | 'denied';

export function browserPermission(): BrowserPermission {
  if (Platform.OS !== 'web') return 'unsupported';
  const N = (globalThis as any).Notification;
  if (!N) return 'unsupported';
  const p = N.permission;
  return p === 'granted' || p === 'denied' ? p : 'default';
}

export async function askBrowserPermission(): Promise<BrowserPermission> {
  const N = (globalThis as any).Notification;
  if (Platform.OS !== 'web' || !N?.requestPermission) return browserPermission();
  try {
    // older Safari takes a callback instead of returning a promise
    await new Promise<void>((resolve) => {
      const r = N.requestPermission(() => resolve());
      if (r && typeof r.then === 'function') r.then(() => resolve(), () => resolve());
    });
  } catch {
    // ignore
  }
  return browserPermission();
}

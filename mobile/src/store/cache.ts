// What Home and the chat list last showed, saved on the device so they're there at once on launch and still there
// when Notch can't be reached (server down, phone off the Wi-Fi). Read once at startup (App.tsx), handed to the
// connection when it starts (only for the same pairing), and written a moment after fresh data arrives.
// Nothing is queued while offline: this is only for looking.
import type { ConnSnapshot } from '../connection';
import { clearCache, readCache, writeCache } from '../native/cacheFile';

const VERSION = 1;
const MAX_ALERTS = 60;
const MAX_CONVERSATIONS = 100;
const SAVE_DELAY_MS = 1500;

/** The parts of the connection's snapshot worth keeping. */
export const CACHED = [
  'tracking',
  'alerts',
  'brief',
  'briefAt',
  'robot',
  'quietUntil',
  'alertPrefs',
  'quietKnown',
  'automations',
  'conversations',
  'pins',
  'computers',
  'deviceOnline',
  'volume',
  'user',
  'updatedAt',
] as const;

export type CachedPart = Pick<ConnSnapshot, (typeof CACHED)[number]>;
type CacheFile = { v: number; deviceId: string; data: Partial<CachedPart> };

let loaded: CacheFile | null = null;

export async function loadCache() {
  const raw = await readCache();
  if (!raw) return;
  try {
    const f = JSON.parse(raw);
    if (f && f.v === VERSION && typeof f.deviceId === 'string' && f.data && typeof f.data === 'object') loaded = f;
  } catch {
    // unreadable: start empty
  }
}

/** What was saved for this pairing (another pairing's data is never shown). */
export function cachedFor(deviceId: string): Partial<CachedPart> {
  if (!loaded || !deviceId || loaded.deviceId !== deviceId) return {};
  return loaded.data;
}

let timer: ReturnType<typeof setTimeout> | undefined;
let lastJson = '';

/** Save soon (bursts of updates become one write). */
export function saveCacheSoon(deviceId: string, s: ConnSnapshot) {
  if (!deviceId || !s.updatedAt) return; // nothing fresh from the server yet
  clearTimeout(timer);
  timer = setTimeout(() => {
    const data: Partial<CachedPart> = {};
    for (const k of CACHED) (data as Record<string, unknown>)[k] = s[k];
    data.alerts = s.alerts ? s.alerts.slice(0, MAX_ALERTS) : s.alerts;
    data.conversations = s.conversations ? s.conversations.slice(0, MAX_CONVERSATIONS) : s.conversations;
    const json = JSON.stringify({ v: VERSION, deviceId, data } satisfies CacheFile);
    if (json === lastJson) return;
    lastJson = json;
    loaded = { v: VERSION, deviceId, data };
    writeCache(json).catch(() => {});
  }, SAVE_DELAY_MS);
}

/** Unpaired: forget everything saved. */
export async function forgetCache() {
  clearTimeout(timer);
  loaded = null;
  lastJson = '';
  await clearCache();
}

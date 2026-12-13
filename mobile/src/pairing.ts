// Pairing: turn a one-time code (from the QR in Notch Desktop, or typed) into a long-lived token.
// See PROTOCOL.md section 1.
import { Platform } from 'react-native';
import * as Device from 'expo-device';
import { deleteItem, getItem, setItem } from './native/storage';

export type Pairing = {
  token: string;
  url: string;          // the address that answered when pairing
  urls: string[];       // every address the server gave us, the working one first
  device_id: string;
  user: string;
  server: string;
  name: string;         // what this phone is called in Notch
  session?: string;     // signed in with an account (account.ts): for the account pages
  email?: string;
};

export type PairLink = { code: string; urls: string[] };

const KEY = 'notch.pairing';
const TIMEOUT_MS = 2500;
export const DEFAULT_PORT = 8765;
/** Where Notch lives on the internet: a new phone pairs here with just a code (Change… for a server at home). */
export const DEFAULT_SERVER = 'https://notch.heynotch.in';

/** "https://notch.heynotch.in" -> "notch.heynotch.in" */
export function hostOf(u: string): string {
  return String(u || '').replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
}

function browserName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

export function phoneName(): string {
  if (Platform.OS === 'web') return browserName();
  const n = (Device.deviceName || '').trim();
  return n || 'iPhone';
}

/** Web app: when a Notch server serves this page under /app, that server is the address to pair with. */
export function webDefaultServer(): string {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return '';
  const { pathname, origin, hostname, port } = window.location;
  const expoDevServer = (hostname === 'localhost' || hostname === '127.0.0.1') && port === '8081';
  if (!/^\/app(\/|$)/.test(pathname) || expoDevServer) return '';
  return origin;
}

export function isLocalDev(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

export function cleanCode(s: string): string {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** notch://pair?c=K7Q2MX&u=<url1>|<url2>  (each URL percent-encoded, joined with |) */
export function parsePairLink(link: string | null | undefined): PairLink | null {
  if (!link) return null;
  const m = /^notch:\/*pair\/?\?(.*)$/i.exec(String(link).trim());
  if (!m) return null;
  let code = '';
  let urls: string[] = [];
  for (const part of m[1].split('&')) {
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    const v = i < 0 ? '' : part.slice(i + 1);
    if (k === 'c') code = cleanCode(decode(v));
    if (k === 'u') {
      urls = v
        .split(/\||%7C/i)
        .map(decode)
        .flatMap((u) => u.split('|'))
        .map((u) => u.trim())
        .filter(Boolean);
    }
  }
  if (code.length < 4) return null;
  return { code, urls };
}

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === 'localhost' ||
    !h.includes('.') ||
    h.endsWith('.local') ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

/** "192.168.1.5:8765" -> "http://192.168.1.5:8765"; "notch.example.com" -> "https://notch.example.com" */
export function normalizeBase(input: string): string {
  let u = String(input || '').trim();
  if (!u) return '';
  u = u.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
    const host = u.split(/[/:]/)[0];
    u = (isLocalHost(host) ? 'http://' : 'https://') + u;
  }
  u = u.replace(/\/+$/, '').replace(/\/(client|desktop)$/i, '').replace(/\/+$/, '');
  return u;
}

/** What to try for an address someone typed: as typed, then with Notch's default port if it's a bare local host. */
export function candidates(input: string): string[] {
  const base = normalizeBase(input);
  if (!base) return [];
  const out = [base];
  const m = /^(https?):\/\/([^/:]+)(:\d+)?(\/.*)?$/i.exec(base);
  if (m && !m[3] && m[1].toLowerCase() === 'http' && isLocalHost(m[2])) {
    out.push(`http://${m[2]}:${DEFAULT_PORT}${m[4] || ''}`);
  }
  return out;
}

export class PairError extends Error {}

async function postWithTimeout(url: string, body: unknown): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Try each address in order (~2.5 s each), keep the first that answers. */
export async function redeem(code: string, urls: string[], name = phoneName()): Promise<Pairing> {
  const tried = Array.from(new Set(urls.flatMap(candidates)));
  if (!tried.length) throw new PairError('Enter the server address shown by Notch.');
  const clean = cleanCode(code);
  if (clean.length < 4) throw new PairError('Enter the code shown by Notch.');

  for (const base of tried) {
    let res: Response;
    try {
      res = await postWithTimeout(`${base}/api/pair`, { code: clean, name, kind: 'phone' });
    } catch {
      continue; // unreachable or too slow: try the next address
    }
    let data: Record<string, unknown> = {};
    try {
      data = await res.json();
    } catch {
      // not JSON
    }
    if (res.ok && typeof data.token === 'string' && data.token) {
      const url = base;
      const pairing: Pairing = {
        token: data.token,
        url,
        urls: [url, ...tried.filter((u) => u !== url), ...(typeof data.url === 'string' ? [normalizeBase(data.url)] : [])]
          .filter((u, i, a) => u && a.indexOf(u) === i),
        device_id: String(data.device_id || ''),
        user: String(data.user || ''),
        server: String(data.server || 'Notch'),
        name,
      };
      await savePairing(pairing);
      return pairing;
    }
    if (res.status === 400 || res.status === 404 || res.status === 401 || res.status === 403) {
      throw new PairError(typeof data.detail === 'string' ? data.detail : 'That code is wrong or has expired.');
    }
    // 5xx or something odd: try the next address
  }
  throw new PairError("Couldn't reach Notch. Make sure this phone is on the same Wi-Fi as the computer running Notch.");
}

export async function loadPairing(): Promise<Pairing | null> {
  const raw = await getItem(KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Pairing;
    if (!p.token || !p.url) return null;
    return { ...p, urls: p.urls?.length ? p.urls : [p.url] };
  } catch {
    return null;
  }
}

export async function savePairing(p: Pairing) {
  await setItem(KEY, JSON.stringify(p));
}

export async function clearPairing() {
  await deleteItem(KEY);
}

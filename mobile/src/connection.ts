// The one live line to the Notch server (PROTOCOL.md section 2). The phone dials out, says hello with its token,
// answers pings, and reconnects by itself (1 s doubling to 30 s; no message for 70 s = dead line).
import { AppState, type AppStateStatus, Platform } from 'react-native';
import Constants from 'expo-constants';
import type { Pairing } from './pairing';
import { cachedFor, saveCacheSoon } from './store/cache';
import { isDismissed } from './store/local';
import { createStore, useStore } from './store/store';

export type ConnState = 'idle' | 'connecting' | 'connected' | 'offline';
export type Computer = { name: string; label: string; platform: string };
export type PairedDevice = {
  id: string;
  name: string;
  kind: string;
  created?: number | string | null;
  last_seen?: number | string | null;
  online?: boolean;
};
export type ActivityItem = { key: string; kind: string; time: string; text: string };
export type HistoryMessage = { role: 'user' | 'assistant'; text: string; emotion?: string };
export type Answer = { id: string; text?: string; emotion?: string; tools?: string[]; error?: string };

export type Volume = { level: number; levels: number; db: number };

// Home and Chats (PROTOCOL.md: conversations, conversation, alerts, tracking). The server sends unix seconds;
// every time below is converted to milliseconds.
export type ConvSummary = {
  id: string;
  start: number;
  end: number;
  title: string | null;   // null until Notch has named it (a few minutes after it ends)
  preview: string;        // how it began
  last: string;           // the last thing said, when the server sends it as text
  count: number;
  sources: string[];      // voice (said to the robot), computer, phone, web
  open: boolean;          // still going: you can carry on in it
};
// `ts` = the server's own `t` (unix seconds), sent back as is when pinning a message
export type ConvMessage = { t: number; ts?: number; role: 'user' | 'assistant' | 'step'; text: string; source?: string; device?: string };
export type ConvDetail = ConvSummary & { messages: ConvMessage[] };
export type AlertState = 'open' | 'done' | 'expired';
export type NotchAlert = {
  id: string;
  t: number;
  kind: string;
  title: string;
  text: string;
  watched?: boolean;
  actions: string[];      // besides "dismiss" (always allowed): allow, deny, reply, retry, snooze (PROTOCOL.md 3)
  state: AlertState;
  result: string;         // what came of it, a quiet line
  computer: string;       // approvals: where it's waiting
  expires: number;        // approvals: ms, 0 = no expiry
  chat: string;           // WhatsApp: who to reply to
  quiet: boolean;         // kept quietly during quiet hours
  dismissed: boolean;
};
export type Reminder = { id: string; kind: 'timer' | 'reminder'; text: string; at: number };
export type SourceKey = 'whatsapp_direct' | 'print_farm';
export type Watch = {
  id: string;
  kind: string;
  title: string;
  detail: string;
  removable: boolean;      // stop_watch / source / toggle_rule applies
  source: SourceKey | null; // the built-in "WhatsApp direct messages" (id wa-direct) and "Print farm" (id farm)
  computer: string;        // folder rules
  ruleId: string;          // folder rules
  enabled: boolean;        // folder rules and sources
  chat: string;            // watched WhatsApp chats
  words: string[] | null;  // only when it mentions these ([] = every message; null = not told)
  sayAloud: boolean | null;
};
export type Job = { id: string; task: string; brain: string; status: string; line: string; computer: string };
export type AutomationShort = { id: string; kind: 'schedule' | 'trigger'; title: string; enabled: boolean };
export type Tracking = {
  reminders: Reminder[];
  watching: Watch[];
  notes: string[];
  jobs: Job[];
  automations: AutomationShort[]; // the short list that comes with tracking (Settings fetches the full one)
  saved: boolean;
};
export type Feature = 'conversations' | 'alerts' | 'tracking' | 'automations' | 'pins';

export type PrefOnOff = 'on' | 'off';
export type AlertPrefs = {
  approval: PrefOnOff;
  job: PrefOnOff;
  reminder: PrefOnOff;
  whatsapp: PrefOnOff;
  failed: PrefOnOff;
  printer: 'all' | 'errors' | 'off';
};
export type Robot = {
  online: boolean | null;
  fw: string | null;
  rssi: number | null;     // dBm
  uptime: number | null;   // seconds, as of `at`
  muted: boolean | null;
  ip: string | null;
  at: number;              // ms when this was heard
};
export type AutomationAction =
  | { type: 'routine'; name: string; computer?: string }
  | { type: 'open'; target: string; computer?: string }
  | { type: 'say'; text: string }
  | { type: 'ask'; text: string };
export type Automation = {
  id: string;
  kind: 'schedule' | 'trigger';
  title: string;
  enabled: boolean;
  when?: { days: number[]; time: string }; // Mon=1 … Sun=7, "HH:MM"
  on?: string;                             // print_finished | print_error | whatsapp
  match?: string;
  action: AutomationAction;
  lastRun: number;                         // ms, 0 = never
  raw: Record<string, unknown>;            // exactly what the server sent (saved back with `enabled` flipped)
};
export type Pin = { id: string; conversation: string; t: number; text: string; title: string };
export type SearchHit = { id: string; title: string; t: number; role: string; snippet: string };
export type BriefCount = { n: number; names: string[] };
export type Brief = {
  date: string;
  show: boolean;
  greeting: string;
  reminders: { text: string; at: number; kind: string }[];
  printing: { printing: BriefCount; done: BriefCount; errors: BriefCount; ready: BriefCount; offline: BriefCount } | null;
  whatsapp: { unread: number; from: string[] } | null;
  overnight: { jobs: { title: string; ok: boolean }[]; alerts: BriefCount };
};

const asVolume = (v: any): Volume | null =>
  v && typeof v.level === 'number' && typeof v.levels === 'number'
    ? { level: v.level, levels: v.levels, db: Number(v.db) || 0 }
    : null;

export type ConnSnapshot = {
  state: ConnState;
  error: string;
  failures: number;        // failed attempts since the last good connection
  user: string;
  serverName: string;
  url: string;
  deviceId: string;
  phoneName: string;
  deviceOnline: boolean | null;
  computers: Computer[];
  devices: PairedDevice[] | null;
  pairCode: { code: string; until: number } | null;   // a code this phone asked for (Settings > Add a device)
  activity: ActivityItem[]; // since launch, newest first
  everConnected: boolean;
  volume: Volume | null;   // the robot's volume, 1-10 (same as the website and the desktop app)
  conversations: ConvSummary[] | null;            // newest first; null = not loaded yet
  threads: Record<string, ConvDetail | null>;     // conversations opened so far (null = the server doesn't know it)
  alerts: NotchAlert[] | null;                    // newest first
  tracking: Tracking | null;
  unsupported: Feature[];                         // an older server that never answered these
  // Controls (PROTOCOL.md 3)
  robot: Robot | null;                            // null = this server doesn't say
  quietUntil: number;                             // ms; 0 = not quiet
  alertPrefs: AlertPrefs | null;
  quietKnown: boolean;                            // the server has told us about quiet hours at least once
  automations: Automation[] | null;
  pins: Pin[] | null;                             // newest first
  search: { q: string; items: SearchHit[] } | null;
  brief: Brief | null;
  briefAt: number;                                // ms when the brief came
  updatedAt: number;                              // ms of the last fresh data from Notch (0 = none yet)
  fromCache: boolean;                             // what's shown came from this device's cache, not (yet) Notch
};

type Handlers = {
  welcome: () => void;
  answer: (a: Answer) => void;
  transcript: (t: { id: string; text: string }) => void;
  activity: (a: ActivityItem) => void;
  history: (m: HistoryMessage[]) => void;
  unauthorized: (why: string) => void;
  conversationsChanged: () => void;
  conversation: (id: string, c: ConvDetail | null) => void;
  alert: (a: NotchAlert) => void;
  /** replies to the app's own controls: track_result, alert_result, automation_result, handoff_result,
   *  conversation_deleted, robot (controls.ts turns them into short notices) */
  control: (msg: Record<string, any>) => void;
  /** replies to the voice picker: voices, voice_sample, voice_set (voices.ts matches them to its requests) */
  voice: (msg: Record<string, any>) => void;
  /** a pop-up meant for this device right now (notify.ts shows it) */
  popup: (msg: Record<string, any>) => void;
  /** the per-source notification rules: a reply to notify_rules / notify_rule_set, or a broadcast (notify.ts) */
  notifyRules: (msg: Record<string, any>) => void;
};

export const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0';
// the web app is a separate client, so it doesn't push the phone off the server (same device name = replaced)
const DEVICE = Platform.OS === 'web' ? 'web' : 'iphone';
const MAX_ACTIVITY = 300;
const WATCHDOG_MS = 70_000;
const OPEN_TIMEOUT_MS = 10_000;
const ASK_TIMEOUT_MS = 180_000;
const STALE_MS = 25_000;      // back from the background with no ping for this long: assume the socket died
const FEATURE_WAIT_MS = 8_000; // no reply to conversations / alerts / tracking by then: an older server
const MAX_ALERTS = 300;

const blank: ConnSnapshot = {
  state: 'idle',
  error: '',
  failures: 0,
  user: '',
  serverName: 'Notch',
  url: '',
  deviceId: '',
  phoneName: '',
  deviceOnline: null,
  volume: null,
  computers: [],
  devices: null,
  pairCode: null,
  activity: [],
  everConnected: false,
  conversations: null,
  threads: {},
  alerts: null,
  tracking: null,
  unsupported: [],
  robot: null,
  quietUntil: 0,
  alertPrefs: null,
  quietKnown: false,
  automations: null,
  pins: null,
  search: null,
  brief: null,
  briefAt: 0,
  updatedAt: 0,
  fromCache: false,
};

export function wsUrl(base: string): string {
  return `${base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:').replace(/\/+$/, '')}/client`;
}

function asComputers(v: unknown): Computer[] | null {
  if (!Array.isArray(v)) return null;
  return v
    .filter((c) => c && typeof c === 'object')
    .map((c: Record<string, unknown>) => ({
      name: String(c.name ?? ''),
      label: String(c.label ?? c.name ?? 'Computer'),
      platform: String(c.platform ?? ''),
    }));
}

/** Unix seconds (or ms, or an ISO date) -> ms. */
export function toMs(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return toMs(n);
    const d = Date.parse(v);
    return Number.isFinite(d) ? d : 0;
  }
  return 0;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

function asSummary(c: any): ConvSummary | null {
  if (!c || typeof c !== 'object' || c.id == null) return null;
  const start = toMs(c.start);
  const last =
    typeof c.last === 'string' ? c.last : c.last && typeof c.last === 'object' ? text(c.last.text) : '';
  return {
    id: String(c.id),
    start,
    end: toMs(c.end) || (typeof c.last === 'number' ? toMs(c.last) : 0) || start,
    title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : null,
    preview: text(c.preview).trim(),
    last: last.trim(),
    count: Number(c.count) || 0,
    sources: Array.isArray(c.sources) ? c.sources.map(String) : [],
    open: !!c.open,
  };
}

function asDetail(c: any): ConvDetail | null {
  const sum = asSummary(c);
  if (!sum) return null;
  const messages: ConvMessage[] = Array.isArray(c.messages)
    ? c.messages
        .filter((m: any) => m && typeof m === 'object' && text(m.text).trim())
        .map((m: any) => ({
          t: toMs(m.t),
          ...(typeof m.t === 'number' ? { ts: m.t } : {}),
          role: m.role === 'user' || m.role === 'step' ? m.role : 'assistant',
          text: text(m.text).trim(),
          ...(m.source ? { source: String(m.source) } : {}),
          ...(m.device ? { device: String(m.device) } : {}),
        }))
    : [];
  return { ...sum, messages };
}

function asAlert(a: any): NotchAlert | null {
  if (!a || typeof a !== 'object') return null;
  const t = toMs(a.t) || Date.now();
  const kind = text(a.kind).toLowerCase() || 'notice';
  const title = text(a.title).trim();
  const body = text(a.text).trim();
  if (!title && !body) return null;
  const state = text(a.state).toLowerCase();
  return {
    id: a.id != null ? String(a.id) : `${kind}-${t}`,
    t,
    kind,
    title: title || body,
    text: title ? body : '',
    watched: !!a.watched,
    actions: Array.isArray(a.actions) ? a.actions.map((x: unknown) => text(x).toLowerCase()).filter((x: string) => x && x !== 'dismiss') : [],
    state: state === 'done' || state === 'expired' ? state : 'open',
    result: text(a.result).trim(),
    computer: text(a.computer).trim(),
    expires: toMs(a.expires),
    chat: text(a.chat).trim(),
    quiet: !!a.quiet,
    dismissed: !!a.dismissed || state === 'dismissed',
  };
}

const SOURCES: Record<string, SourceKey> = {
  'wa-direct': 'whatsapp_direct',
  whatsapp_direct: 'whatsapp_direct',
  farm: 'print_farm',
  print_farm: 'print_farm',
};

function asWatch(w: any, i: number): Watch {
  const id = text(w.id) || `w${i}`;
  const kind = text(w.kind).toLowerCase();
  const src = SOURCES[text(w.source)] ?? SOURCES[id] ?? null;
  return {
    id,
    kind,
    title: text(w.title).trim(),
    detail: text(w.detail).trim(),
    removable: !!w.removable,
    source: src,
    computer: text(w.computer).trim(),
    ruleId: text(w.rule_id ?? w.ruleId).trim(),
    enabled: w.enabled !== false,
    chat: text(w.chat).trim(),
    words: Array.isArray(w.words) ? w.words.map(text).map((s: string) => s.trim()).filter(Boolean) : null,
    sayAloud: typeof w.say_aloud === 'boolean' ? w.say_aloud : null,
  };
}

const onOff = (v: unknown): PrefOnOff => (v === 'off' || v === false ? 'off' : 'on');

export function asPrefs(p: any): AlertPrefs | null {
  if (!p || typeof p !== 'object') return null;
  return {
    approval: onOff(p.approval),
    job: onOff(p.job),
    reminder: onOff(p.reminder),
    whatsapp: onOff(p.whatsapp),
    failed: onOff(p.failed),
    printer: p.printer === 'errors' || p.printer === 'off' ? p.printer : 'all',
  };
}

function asRobot(r: any): Robot | null {
  if (!r || typeof r !== 'object') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    online: typeof r.online === 'boolean' ? r.online : null,
    fw: r.fw != null && String(r.fw).trim() ? String(r.fw).trim() : null,
    rssi: num(r.rssi),
    uptime: num(r.uptime),
    muted: typeof r.muted === 'boolean' ? r.muted : null,
    ip: r.ip ? String(r.ip) : null,
    at: Date.now(),
  };
}

function asAutomation(a: any): Automation | null {
  if (!a || typeof a !== 'object' || a.id == null) return null;
  const act = a.action && typeof a.action === 'object' ? a.action : {};
  const type = text(act.type);
  const computer = act.computer ? text(act.computer) : undefined;
  const action: AutomationAction =
    type === 'routine'
      ? { type, name: text(act.name), ...(computer ? { computer } : {}) }
      : type === 'open'
        ? { type, target: text(act.target), ...(computer ? { computer } : {}) }
        : type === 'ask'
          ? { type, text: text(act.text) }
          : { type: 'say', text: text(act.text) };
  const when =
    a.when && typeof a.when === 'object'
      ? {
          days: Array.isArray(a.when.days) ? a.when.days.map(Number).filter((d: number) => d >= 1 && d <= 7) : [],
          time: text(a.when.time),
        }
      : undefined;
  return {
    id: String(a.id),
    kind: a.kind === 'trigger' ? 'trigger' : 'schedule',
    title: text(a.title).trim(),
    enabled: a.enabled !== false,
    ...(when ? { when } : {}),
    ...(a.on ? { on: text(a.on) } : {}),
    ...(a.match ? { match: text(a.match) } : {}),
    action,
    lastRun: toMs(a.last_run),
    raw: a,
  };
}

function asCount(v: unknown): BriefCount {
  if (typeof v === 'number' && Number.isFinite(v)) return { n: Math.max(0, v), names: [] };
  if (typeof v === 'string' && v.trim()) return { n: 1, names: [v.trim()] };
  if (Array.isArray(v)) {
    const names = v
      .map((x: any) =>
        typeof x === 'string' ? x : x && typeof x === 'object' ? text(x.title ?? x.name ?? x.text ?? x.printer) : '',
      )
      .map((s) => s.trim())
      .filter(Boolean);
    return { n: v.length, names };
  }
  if (v && typeof v === 'object' && typeof (v as any).count === 'number') return { n: (v as any).count, names: [] };
  return { n: 0, names: [] };
}

function asBrief(m: any): Brief {
  const p = m.printing && typeof m.printing === 'object' ? m.printing : null;
  const w = m.whatsapp && typeof m.whatsapp === 'object' ? m.whatsapp : null;
  const o = m.overnight && typeof m.overnight === 'object' ? m.overnight : {};
  return {
    date: text(m.date),
    show: !!m.show,
    greeting: text(m.greeting).trim(),
    reminders: Array.isArray(m.reminders)
      ? m.reminders
          .filter((r: any) => r && typeof r === 'object' && text(r.text).trim())
          .map((r: any) => ({ text: text(r.text).trim(), at: toMs(r.at), kind: text(r.kind) || 'reminder' }))
      : [],
    printing: p
      ? {
          printing: asCount(p.printing),
          done: asCount(p.done),
          errors: asCount(p.errors),
          ready: asCount(p.ready),
          offline: asCount(p.offline),
        }
      : null,
    whatsapp: w
      ? { unread: Number(w.unread) || 0, from: Array.isArray(w.from) ? w.from.map(text).filter(Boolean) : [] }
      : null,
    overnight: {
      jobs: Array.isArray(o.jobs)
        ? o.jobs
            .filter((j: any) => j && typeof j === 'object')
            .map((j: any) => ({ title: text(j.title ?? j.task).trim() || 'A job', ok: j.ok !== false }))
        : [],
      alerts: asCount(o.alerts),
    },
  };
}

/** quiet_state {until, prefs}, or the same inside welcome / tracking under a few likely names */
function quietPatch(m: any): Partial<ConnSnapshot> | null {
  const q = m.quiet_state && typeof m.quiet_state === 'object' ? m.quiet_state : m.quiet && typeof m.quiet === 'object' ? m.quiet : null;
  const until = q ? q.until : m.quiet_until !== undefined ? m.quiet_until : m.type === 'quiet_state' ? m.until : undefined;
  const prefs = asPrefs(q ? q.prefs : m.alert_prefs !== undefined ? m.alert_prefs : m.type === 'quiet_state' ? m.prefs : undefined);
  if (until === undefined && !prefs) return null;
  const p: Partial<ConnSnapshot> = { quietKnown: true };
  if (until !== undefined) p.quietUntil = toMs(until);
  if (prefs) p.alertPrefs = prefs;
  return p;
}

function asTracking(m: any): Tracking {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  return {
    reminders: list(m.reminders).map((r: any, i: number) => ({
      id: text(r.id) || `r${i}`,
      kind: r.kind === 'timer' ? 'timer' : 'reminder',
      text: text(r.text).trim() || (r.kind === 'timer' ? 'Timer' : 'Reminder'),
      at: toMs(r.at),
    })),
    watching: list(m.watching).map(asWatch),
    // kept as sent (empty ones too): forget_note / update_note name a note by its index here
    notes: Array.isArray(m.notes) ? m.notes.map((n: any) => (typeof n === 'string' ? n : text(n?.text)).trim()) : [],
    jobs: list(m.jobs).map((j: any, i: number) => ({
      id: text(j.id) || `j${i}`,
      task: text(j.task).trim() || 'A job',
      brain: text(j.brain).trim(),
      status: text(j.status).toLowerCase() || 'running',
      line: text(j.line).trim(),
      computer: text(j.computer).trim(),
    })),
    automations: list(m.automations)
      .filter((a: any) => a.id != null)
      .map((a: any) => ({
        id: String(a.id),
        kind: a.kind === 'trigger' ? 'trigger' : 'schedule',
        title: text(a.title).trim(),
        enabled: a.enabled !== false,
      })),
    saved: m.saved !== false,
  };
}

// Messages that bring fresh data worth keeping on the device (store/cache.ts)
const FRESH = new Set([
  'welcome',
  'tracking',
  'alerts',
  'alert',
  'alert_update',
  'brief',
  'conversations',
  'pins',
  'automations',
  'quiet_state',
  'robot',
  'conversation_deleted',
]);

export class Connection {
  readonly store = createStore<ConnSnapshot>(blank);
  /** true while the line to Notch is up (changes need it; nothing is queued) */
  readonly online = createStore(false);

  private pairing: Pairing | null = null;
  private ws: WebSocket | null = null;
  private gen = 0;
  private retry = 1000;
  private urlIndex = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private openTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private lastMessageAt = 0;
  private refused: string | null = null;
  private stopped = true;
  private asks = new Map<string, ReturnType<typeof setTimeout>>();
  private seq = 0;
  private handlers: { [K in keyof Handlers]: Set<Handlers[K]> } = {
    welcome: new Set(),
    answer: new Set(),
    transcript: new Set(),
    activity: new Set(),
    history: new Set(),
    unauthorized: new Set(),
    conversationsChanged: new Set(),
    conversation: new Set(),
    alert: new Set(),
    control: new Set(),
    voice: new Set(),
    popup: new Set(),
    notifyRules: new Set(),
  };
  private appStateSub: { remove: () => void } | null = null;
  private featureTimer: ReturnType<typeof setTimeout> | undefined;
  private listTimer: ReturnType<typeof setTimeout> | undefined;
  private trackTimer: ReturnType<typeof setTimeout> | undefined;
  private features: string[] = []; // what the server says it can do (welcome)
  private voiceWavs = new Map<string, string>(); // streamed voice messages: the WAV, until the transcript comes
  private searchQ = '';

  on<K extends keyof Handlers>(event: K, fn: Handlers[K]): () => void {
    this.handlers[event].add(fn);
    return () => {
      this.handlers[event].delete(fn);
    };
  }

  private emit<K extends keyof Handlers>(event: K, ...args: Parameters<Handlers[K]>) {
    this.handlers[event].forEach((fn) => {
      try {
        (fn as (...a: Parameters<Handlers[K]>) => void)(...args);
      } catch (e) {
        console.warn(`notch: ${event} handler failed`, e);
      }
    });
  }

  private patch(p: Partial<ConnSnapshot>) {
    this.store.set((s) => ({ ...s, ...p }));
    if (p.state) this.online.set(p.state === 'connected');
  }

  get snapshot() {
    return this.store.get();
  }

  get connected() {
    return this.store.get().state === 'connected';
  }

  start(p: Pairing) {
    this.stop();
    this.pairing = p;
    this.stopped = false;
    this.retry = 1000;
    this.urlIndex = 0;
    // what this device last heard from Notch, at once: Home isn't empty while connecting or when Notch is away
    const cached = cachedFor(p.device_id);
    const fromCache = !!cached.updatedAt;
    this.store.set({
      ...blank,
      ...cached,
      fromCache,
      user: cached.user || p.user,
      serverName: p.server || 'Notch',
      url: p.url,
      deviceId: p.device_id,
      phoneName: p.name,
    });
    this.online.set(false);
    this.appStateSub = AppState.addEventListener('change', this.onAppState);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.appStateSub?.remove();
    this.appStateSub = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    clearTimeout(this.retryTimer);
    this.closeSocket();
    this.failPending('Disconnected.');
    this.patch({ state: 'idle' });
  }

  /** Try again right away (banner "Retry", app back in the foreground). */
  reconnectNow() {
    if (this.stopped || !this.pairing) return;
    this.retry = 1000;
    clearTimeout(this.retryTimer);
    this.closeSocket();
    this.failPending('Lost the connection before Notch answered.');
    this.connect();
  }

  // Presence: tells Notch whether Notch is open in front of the user here, so "Where I am" pop-ups find this device.
  // (A phone in the background gets no pop-up at all: that would need a push service, which Notch doesn't use.)
  // Older servers ignore it.
  private isOpen(): boolean {
    if (Platform.OS === 'web' && typeof document !== 'undefined') return !document.hidden;
    return AppState.currentState === 'active';
  }

  private sendPresence(open = this.isOpen()) {
    if (this.store.get().state === 'connected') this.send({ type: 'presence', open });
  }

  private onVisibility = () => {
    if (this.stopped || typeof document === 'undefined') return;
    this.sendPresence(!document.hidden);
  };

  private onAppState = (next: AppStateStatus) => {
    if (this.stopped) return;
    if (next === 'background' || next === 'inactive') {
      this.sendPresence(false);
      return;
    }
    if (next !== 'active') return;
    this.sendPresence(true);
    const s = this.store.get();
    if (s.state !== 'connected' || Date.now() - this.lastMessageAt > STALE_MS) this.reconnectNow();
  };

  private closeSocket() {
    this.gen++;
    clearTimeout(this.openTimer);
    clearTimeout(this.watchdog);
    clearTimeout(this.featureTimer);
    clearTimeout(this.listTimer);
    clearTimeout(this.trackTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  private connect() {
    if (this.stopped || !this.pairing) return;
    clearTimeout(this.retryTimer);
    const urls = this.pairing.urls?.length ? this.pairing.urls : [this.pairing.url];
    const base = urls[this.urlIndex % urls.length];
    const gen = ++this.gen;
    this.refused = null;
    this.patch({ state: 'connecting', url: base });

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(base));
    } catch {
      this.onClosed(gen, 0);
      return;
    }
    this.ws = ws;
    this.openTimer = setTimeout(() => {
      if (gen === this.gen && ws.readyState !== WebSocket.OPEN) this.onClosed(gen, 0);
    }, OPEN_TIMEOUT_MS);

    ws.onopen = () => {
      if (gen !== this.gen || !this.pairing) return;
      clearTimeout(this.openTimer);
      ws.send(
        JSON.stringify({
          type: 'hello',
          token: this.pairing.token,
          device: DEVICE,
          label: this.pairing.name,
          kind: 'phone',
          platform: Platform.OS,
          version: APP_VERSION,
          tools: [],
        }),
      );
      this.kick(gen);
    };
    ws.onmessage = (ev) => {
      if (gen !== this.gen) return;
      this.kick(gen);
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg && typeof msg === 'object') this.handle(msg);
    };
    ws.onerror = () => {
      // onclose follows with the code
    };
    ws.onclose = (ev) => {
      if (gen !== this.gen) return;
      this.onClosed(gen, ev?.code ?? 0);
    };
  }

  private onClosed(gen: number, code: number) {
    if (gen !== this.gen) return;
    const wasConnected = this.store.get().state === 'connected';
    this.closeSocket();
    this.failPending('Lost the connection before Notch answered.');
    if (this.stopped) return;

    if (code === 4401 || this.refused !== null) {
      const why = this.refused || 'This phone was unpaired.';
      this.patch({ state: 'offline', error: why });
      this.emit('unauthorized', why);
      return;
    }
    const failures = this.store.get().failures + 1;
    if (code === 4409) {
      // the server kept a newer connection with the same device name; don't fight it
      this.patch({ state: 'offline', error: 'Notch is connected to this account on another phone.', failures });
      return;
    }
    if (!wasConnected) this.urlIndex++; // try the next address the server gave us
    this.patch({ state: 'offline', error: "Couldn't reach Notch.", failures });
    this.retryTimer = setTimeout(() => this.connect(), this.retry);
    this.retry = Math.min(this.retry * 2, 30_000);
  }

  private kick(gen: number) {
    this.lastMessageAt = Date.now();
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      if (gen === this.gen) this.onClosed(gen, 0);
    }, WATCHDOG_MS);
  }

  private handle(msg: Record<string, any>) {
    this.handleMessage(msg);
    if (FRESH.has(msg.type)) {
      this.patch({ updatedAt: Date.now(), fromCache: false });
      saveCacheSoon(this.store.get().deviceId, this.store.get());
    }
  }

  private handleMessage(msg: Record<string, any>) {
    switch (msg.type) {
      case 'welcome': {
        this.retry = 1000;
        this.features = Array.isArray(msg.features) ? msg.features.map(String) : [];
        const urls = this.pairing?.urls ?? [];
        if (urls.length) this.urlIndex %= urls.length;
        this.patch({
          state: 'connected',
          error: '',
          failures: 0,
          everConnected: true,
          user: String(msg.user || this.pairing?.user || ''),
          deviceOnline: typeof msg.device_online === 'boolean' ? msg.device_online : null,
          computers: asComputers(msg.computers) ?? [],
          ...(asVolume(msg.volume) ? { volume: asVolume(msg.volume) } : {}),
          ...(asRobot(msg.robot) ? { robot: asRobot(msg.robot) } : {}),
          ...(quietPatch(msg) ?? {}),
        });
        this.emit('welcome');
        this.sendPresence();
        // Home and Chats: fetched on every (re)connect, then kept fresh by the server's pushes
        this.requestConversations();
        this.requestAlerts();
        this.requestTracking();
        this.requestPins();
        this.requestAutomations();
        this.requestBrief();
        this.expectFeatures();
        break;
      }
      case 'error':
        this.refused = String(msg.error || 'Notch turned this phone away.');
        break;
      case 'ping': {
        this.send({ type: 'pong' });
        const p: Partial<ConnSnapshot> = {};
        if (typeof msg.device_online === 'boolean') p.deviceOnline = msg.device_online;
        const comps = asComputers(msg.computers);
        if (comps) p.computers = comps;
        const robot = asRobot(msg.robot);
        if (robot) p.robot = robot;
        this.patch(p);
        break;
      }
      case 'answer': {
        const id = String(msg.id ?? '');
        const t = this.asks.get(id);
        if (t) clearTimeout(t);
        this.asks.delete(id);
        this.emit('answer', {
          id,
          text: typeof msg.text === 'string' ? msg.text : undefined,
          emotion: msg.emotion,
          tools: Array.isArray(msg.tools) ? msg.tools.map(String) : undefined,
          error: msg.error ? String(msg.error) : undefined,
        });
        break;
      }
      case 'transcript': {
        const id = String(msg.id ?? '');
        const wav = this.voiceWavs.get(id);
        this.voiceWavs.delete(id);
        if (wav && msg.error && /got lost/.test(String(msg.error))) {
          // the server lost the stream (e.g. it reconnected meanwhile): send the whole recording instead
          this.send({ type: 'ask_audio', id, audio: wav, format: 'wav', speak: false });
          break;
        }
        this.emit('transcript', { id, text: String(msg.text ?? '') });
        break;
      }
      case 'activity': {
        const item: ActivityItem = {
          key: `${Date.now().toString(36)}-${++this.seq}`,
          kind: String(msg.kind || 'note'),
          time: String(msg.time || ''),
          text: String(msg.text ?? ''),
        };
        this.store.set((s) => ({ ...s, activity: [item, ...s.activity].slice(0, MAX_ACTIVITY) }));
        this.emit('activity', item);
        break;
      }
      case 'history': {
        const list: HistoryMessage[] = Array.isArray(msg.messages)
          ? msg.messages
              .filter((m: any) => m && typeof m.text === 'string' && m.text.trim())
              .map((m: any) => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text, emotion: m.emotion }))
          : [];
        this.emit('history', list);
        break;
      }
      case 'voices':
      case 'voice_sample':
      case 'voice_set':
        this.emit('voice', msg);
        break;
      case 'popup':
        this.emit('popup', msg);
        break;
      case 'notify_rules':
        this.emit('notifyRules', msg);
        break;
      case 'volume': {
        const v = asVolume(msg);
        if (v) this.patch({ volume: v });
        break;
      }
      case 'pair_code':
        if (typeof msg.code === 'string' && msg.code) {
          this.patch({ pairCode: { code: msg.code, until: Date.now() + Number(msg.expires_in || 600) * 1000 } });
        }
        break;
      case 'devices':
        if (msg.added && this.snapshot.pairCode) this.patch({ pairCode: null });   // a new device just used a code
        if (Array.isArray(msg.devices)) {
          this.patch({
            devices: msg.devices.map((d: any) => ({
              id: String(d.id ?? ''),
              name: String(d.name ?? 'Device'),
              kind: String(d.kind ?? ''),
              created: d.created ?? null,
              last_seen: d.last_seen ?? null,
              online: !!d.online,
            })),
          });
        }
        break;
      case 'conversations': {
        const items = Array.isArray(msg.items)
          ? (msg.items.map(asSummary).filter(Boolean) as ConvSummary[])
          : [];
        items.sort((a, b) => b.end - a.end);
        this.supported('conversations');
        this.patch({ conversations: items });
        break;
      }
      case 'conversation': {
        const detail = asDetail(msg.conversation);
        const id = String(msg.id ?? detail?.id ?? '');
        if (!id) break;
        this.store.set((s) => {
          let conversations = s.conversations;
          if (detail && conversations) {
            // the list follows what we just learnt (a title, more messages, closed)
            const { messages: _m, ...summary } = detail;
            conversations = conversations.map((c) => (c.id === id ? summary : c));
          }
          return { ...s, threads: { ...s.threads, [id]: detail }, conversations };
        });
        this.emit('conversation', id, detail);
        break;
      }
      case 'conversations_changed':
        clearTimeout(this.listTimer); // a burst of changes = one fetch
        this.listTimer = setTimeout(() => this.requestConversations(), 200);
        this.emit('conversationsChanged');
        break;
      case 'alerts': {
        const items = Array.isArray(msg.items)
          ? (msg.items.map(asAlert).filter((a: NotchAlert | null) => a && !a.dismissed && !isDismissed(a.id)) as NotchAlert[])
          : [];
        items.sort((a, b) => b.t - a.t);
        this.supported('alerts');
        this.patch({ alerts: items.slice(0, MAX_ALERTS) });
        break;
      }
      case 'alert': {
        const a = asAlert(msg);
        if (!a || a.dismissed || isDismissed(a.id)) break;
        this.store.set((s) => ({
          ...s,
          alerts: [a, ...(s.alerts ?? []).filter((x) => x.id !== a.id)].slice(0, MAX_ALERTS),
        }));
        this.emit('alert', a);
        break;
      }
      case 'tracking':
        this.supported('tracking');
        this.patch({ tracking: asTracking(msg), ...(quietPatch(msg) ?? {}) });
        break;
      case 'tracking_changed':
        clearTimeout(this.trackTimer); // a burst of changes = one fetch
        this.trackTimer = setTimeout(() => this.requestTracking(), 120);
        break;

      // ---- Controls (PROTOCOL.md 3) ----
      case 'alert_update': {
        const a = asAlert(msg.alert ?? msg);
        if (!a) break;
        this.store.set((s) => {
          const list = s.alerts ?? [];
          if (a.dismissed || isDismissed(a.id)) return { ...s, alerts: list.filter((x) => x.id !== a.id) };
          const has = list.some((x) => x.id === a.id);
          const next = has ? list.map((x) => (x.id === a.id ? a : x)) : [a, ...list].sort((x, y) => y.t - x.t);
          return { ...s, alerts: next.slice(0, MAX_ALERTS) };
        });
        this.emit('control', msg);
        break;
      }
      case 'robot': {
        const robot = asRobot(msg.robot ?? msg);
        if (robot) this.patch({ robot });
        this.emit('control', msg);
        break;
      }
      case 'quiet_state': {
        const q = quietPatch(msg);
        if (q) this.patch(q);
        break;
      }
      case 'automations': {
        const items = Array.isArray(msg.items) ? (msg.items.map(asAutomation).filter(Boolean) as Automation[]) : [];
        this.supported('automations');
        this.patch({ automations: items });
        this.emit('control', msg);
        break;
      }
      case 'automations_changed':
        this.requestAutomations();
        break;
      case 'pins': {
        const items: Pin[] = Array.isArray(msg.items)
          ? msg.items
              .filter((p: any) => p && typeof p === 'object' && p.id != null)
              .map((p: any) => ({
                id: String(p.id),
                conversation: text(p.conversation),
                t: toMs(p.t),
                text: text(p.text).trim(),
                title: text(p.title).trim(),
              }))
          : [];
        items.sort((a, b) => b.t - a.t);
        this.supported('pins');
        this.patch({ pins: items });
        break;
      }
      case 'pins_changed':
        this.requestPins();
        break;
      case 'conversations_search': {
        if (text(msg.q).trim().toLowerCase() !== this.searchQ.toLowerCase()) break; // an answer to an older query
        const q = this.searchQ;
        const items: SearchHit[] = Array.isArray(msg.items)
          ? msg.items
              .filter((h: any) => h && typeof h === 'object' && h.id != null)
              .map((h: any) => ({
                id: String(h.id),
                title: text(h.title).trim(),
                t: toMs(h.t),
                role: text(h.role),
                snippet: text(h.snippet).replace(/\s+/g, ' ').trim(),
              }))
          : [];
        this.patch({ search: { q, items } });
        break;
      }
      case 'conversation_deleted': {
        const id = text(msg.id);
        if (msg.ok === false) {
          // not deleted after all: put the list back the way Notch has it
          this.requestConversations();
          this.requestPins();
          this.emit('control', msg);
          break;
        }
        this.store.set((s) => ({
          ...s,
          conversations: s.conversations ? s.conversations.filter((c) => c.id !== id) : s.conversations,
          threads: id in s.threads ? { ...s.threads, [id]: null } : s.threads,
          pins: s.pins ? s.pins.filter((p) => p.conversation !== id) : s.pins,
          search: s.search ? { ...s.search, items: s.search.items.filter((h) => h.id !== id) } : s.search,
        }));
        this.emit('control', msg);
        break;
      }
      case 'brief':
        this.patch({ brief: asBrief(msg), briefAt: Date.now() });
        break;
      case 'track_result':
      case 'alert_result':
      case 'automation_result':
      case 'handoff_result':
        this.emit('control', msg);
        break;
      default:
        break;
    }
  }

  // A server from before Home and Chats never answers these; after a few seconds, say so instead of spinning.
  private expectFeatures() {
    clearTimeout(this.featureTimer);
    this.featureTimer = setTimeout(() => {
      const s = this.store.get();
      const missing = (['conversations', 'alerts', 'tracking', 'automations', 'pins'] as Feature[]).filter((f) => s[f] === null);
      if (missing.length) this.patch({ unsupported: missing });
    }, FEATURE_WAIT_MS);
  }

  private supported(f: Feature) {
    const u = this.store.get().unsupported;
    if (u.includes(f)) this.patch({ unsupported: u.filter((x) => x !== f) });
  }

  send(msg: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private newAskId() {
    return `p${Date.now().toString(36)}${(++this.seq).toString(36)}`;
  }

  private track(id: string) {
    this.asks.set(
      id,
      setTimeout(() => {
        this.asks.delete(id);
        this.emit('answer', { id, error: 'Notch took too long to answer.' });
      }, ASK_TIMEOUT_MS),
    );
  }

  /** Typed message. Returns the id, or null when not connected. */
  ask(text: string): string | null {
    if (!this.connected) return null;
    const id = this.newAskId();
    if (!this.send({ type: 'ask', id, text, speak: false })) return null;
    this.track(id);
    return id;
  }

  /** The mic button, streamed while he talks: the server has the words the moment he lets go. Returns the id. */
  voiceStart(): string | null {
    if (!this.connected || !this.features.includes('voice_stream')) return null; // older servers: the whole clip
    const id = this.newAskId();
    return this.send({ type: 'voice_start', id }) ? id : null;
  }

  /** 16 kHz mono 16-bit PCM, base64. */
  voiceChunk(id: string, pcm: string) {
    this.send({ type: 'voice_chunk', id, pcm });
  }

  voiceCancel(id: string) {
    this.send({ type: 'voice_cancel', id });
  }

  /** He let go: the words come back as `transcript`. The whole WAV is kept in case the server lost the stream. */
  voiceEnd(id: string, base64: string): string | null {
    if (!this.connected || !this.send({ type: 'voice_end', id, speak: false })) return null;
    this.voiceWavs.set(id, base64);
    setTimeout(() => this.voiceWavs.delete(id), 60000);
    this.track(id);
    return id;
  }

  /** Spoken message: base64 WAV, 16 kHz mono 16-bit. */
  askAudio(base64: string): string | null {
    if (!this.connected) return null;
    const id = this.newAskId();
    if (!this.send({ type: 'ask_audio', id, audio: base64, format: 'wav', speak: false })) return null;
    this.track(id);
    return id;
  }

  requestHistory(limit = 50) {
    this.send({ type: 'history', limit });
  }

  requestDevices() {
    this.send({ type: 'devices' });
  }

  /** A one-time code for a new phone or computer (reply: `pair_code`, kept in `pairCode`). */
  requestPairCode() {
    this.send({ type: 'pair_code' });
  }

  /** The grouped chat list (reply: `conversations`). */
  requestConversations(limit = 100) {
    this.send({ type: 'conversations', limit });
  }

  /** One conversation's messages (reply: `conversation`, stored in `threads[id]`). */
  requestConversation(id: string) {
    this.send({ type: 'conversation', id });
  }

  requestAlerts(limit = 100) {
    this.send({ type: 'alerts', limit });
  }

  /** Reminders, timers, watches, notes and jobs (Home). */
  requestTracking() {
    this.send({ type: 'tracking' });
  }

  /** Schedules and triggers (Settings > Automations). */
  requestAutomations() {
    this.send({ type: 'automations' });
  }

  requestPins() {
    this.send({ type: 'pins' });
  }

  /** The morning brief (Home shows it when `show` is true). */
  requestBrief() {
    this.send({ type: 'brief' });
  }

  /** Search inside messages; '' (or under 2 characters) clears it. */
  search(q: string) {
    const query = q.trim();
    this.searchQ = query.length >= 2 ? query : '';
    if (!this.searchQ) {
      if (this.store.get().search) this.patch({ search: null });
      return;
    }
    this.send({ type: 'conversations_search', q: this.searchQ });
  }

  /** What we're searching for right now (results for anything else are dropped). */
  get searchQuery() {
    return this.searchQ;
  }

  // The robot's volume: {level: 1-10} or {step: +1 / -1}. Once you stop tapping, Notch says a few words at it.
  private volumeTest: ReturnType<typeof setTimeout> | undefined;
  setVolume(change: { level?: number; step?: number }) {
    const v = this.store.get().volume;
    if (v) {          // show it straight away; the server's answer confirms it
      const level = change.level ?? v.level + ((change.step ?? 0) > 0 ? 1 : -1);
      this.patch({ volume: { ...v, level: Math.max(1, Math.min(v.levels, level)) } });
    }
    this.send(change.level != null ? { type: 'volume', level: change.level } : { type: 'volume', step: (change.step ?? 0) > 0 ? 1 : -1 });
    clearTimeout(this.volumeTest);
    this.volumeTest = setTimeout(() => this.send({ type: 'volume', test: true }), 700);
  }

  revoke(id: string) {
    return this.send({ type: 'revoke', id, revoke: id });
  }

  private failPending(why: string) {
    const ids = Array.from(this.asks.keys());
    this.asks.forEach((t) => clearTimeout(t));
    this.asks.clear();
    ids.forEach((id) => this.emit('answer', { id, error: why }));
  }
}

export const connection = new Connection();

/** true while connected to Notch: actions need it (they're greyed out otherwise, and nothing is queued). */
export const useOnline = () => useStore(connection.online);

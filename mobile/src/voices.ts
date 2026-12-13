// Notch's voice (Fish Audio): list and search voices, fetch a sample, pick one. Server: fish_voices.py, the same
// three messages the desktop app uses. Replies carry no request id, so each one answers the oldest request of its
// type still waiting (the server replies in order); callers drop answers for a search they no longer show.
import { connection } from './connection';
import { createStore, useStore } from './store/store';

export type Voice = {
  id: string;
  title: string;
  description: string;
  tags: string[];
  gender: string;
  languages: string[];
  likes: number;
  uses: number;
  hasSample: boolean;
  mine: boolean;
};

export type CurrentVoice = { id: string; title: string; provider: string };

export type VoicesPage = {
  items: Voice[];
  mine: Voice[];
  hasMore: boolean;
  page: number;
  query: string;
  gender: string;
  current: CurrentVoice | null;
  error?: string;
};

export type Gender = '' | 'female' | 'male';

const TIMEOUT_MS = 15_000;
const SLOW = "Notch didn't answer. Try again.";
const OFFLINE = "Notch isn't connected right now.";

/** The voice Notch speaks with, as the server last said (null until asked). */
export const voiceNow = createStore<CurrentVoice | null>(null);
export const useVoiceNow = () => useStore(voiceNow);

type Waiting = { done: boolean; finish: (msg: Record<string, any>) => void };
const queues: Record<string, Waiting[]> = { voices: [], voice_sample: [], voice_set: [] };

function request(msg: Record<string, unknown>): Promise<Record<string, any>> {
  const type = String(msg.type);
  return new Promise((resolve) => {
    if (!connection.send(msg)) {
      resolve({ type, error: OFFLINE });
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const w: Waiting = {
      done: false,
      finish: (reply) => {
        if (w.done) return;
        w.done = true;
        clearTimeout(timer);
        resolve(reply);
      },
    };
    // A request that times out stays in the queue (already finished), so its late reply is used up by it and
    // not taken for the answer to the next one.
    timer = setTimeout(() => w.finish({ type, error: SLOW }), TIMEOUT_MS);
    queues[type].push(w);
  });
}

connection.on('voice', (msg) => {
  const q = queues[msg.type];
  const w = q?.shift();
  if (w) w.finish(msg);
  if (msg.current && typeof msg.current === 'object' && msg.current.id) voiceNow.set(asCurrent(msg.current));
});

// A new connection starts with nothing waiting: whatever was asked on the old one won't be answered.
const dropAll = (why: string) => {
  for (const type of Object.keys(queues)) {
    const q = queues[type];
    queues[type] = [];
    q.forEach((w) => w.finish({ type, error: why }));
  }
};
connection.on('welcome', () => dropAll(OFFLINE));
connection.online.subscribe(() => {
  if (!connection.online.get()) dropAll(OFFLINE);
});

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

function asCurrent(c: any): CurrentVoice {
  return { id: str(c.id), title: str(c.title), provider: str(c.provider) };
}

function asVoice(v: any): Voice {
  return {
    id: str(v.id),
    title: str(v.title) || 'Untitled voice',
    description: str(v.description),
    tags: Array.isArray(v.tags) ? v.tags.map(str).filter(Boolean) : [],
    gender: str(v.gender),
    languages: Array.isArray(v.languages) ? v.languages.map(str) : [],
    likes: Number(v.likes) || 0,
    uses: Number(v.uses) || 0,
    hasSample: !!v.has_sample,
    mine: !!v.mine,
  };
}

const asList = (a: unknown): Voice[] =>
  Array.isArray(a) ? a.filter((v) => v && typeof v === 'object' && v.id).map(asVoice) : [];

/** One page of voices, most popular first. Your own cloned voices come in `mine` (page 1, no filter). */
export async function loadVoices(query: string, gender: Gender, page: number): Promise<VoicesPage> {
  const r = await request({ type: 'voices', query, gender, lang: 'en', page });
  return {
    items: asList(r.items),
    mine: asList(r.mine),
    hasMore: !!r.has_more,
    page: Number(r.page) || page,
    query: typeof r.query === 'string' ? r.query : query,
    gender: typeof r.gender === 'string' ? r.gender : gender,
    current: r.current && r.current.id ? asCurrent(r.current) : null,
    error: r.error ? str(r.error) : undefined,
  };
}

/** Asks once for the voice in use (Settings > Robot > Voice). */
let asked = false;
export function loadVoiceNow() {
  if (asked && voiceNow.get()) return;
  asked = true;
  loadVoices('', '', 1).then((r) => {
    if (r.error) asked = false; // try again next time Settings shows
  });
}

/** A short mp3 of the voice, base64. */
export async function loadSample(id: string): Promise<{ data: string; mime: string } | { error: string }> {
  const r = await request({ type: 'voice_sample', id });
  if (r.error || !r.data) return { error: str(r.error) || "Couldn't play that sample." };
  if (r.id && r.id !== id) return { error: "Couldn't play that sample." };
  return { data: str(r.data), mime: str(r.mime) || 'audio/mpeg' };
}

/** Makes it Notch's voice. */
export async function chooseVoice(id: string): Promise<CurrentVoice | { error: string }> {
  const r = await request({ type: 'voice_set', id });
  if (r.error || !r.ok || !r.current) return { error: str(r.error) || "Couldn't change the voice." };
  return asCurrent(r.current);
}

/** "female · calm · narrator · British": the gender, then up to three other tags. */
export function voiceSub(v: Voice): string {
  const bits = [v.gender, ...v.tags.filter((x) => x.toLowerCase() !== v.gender.toLowerCase()).slice(0, 3)].filter(Boolean);
  return bits.join(' · ') || (v.mine ? 'your voice' : '');
}

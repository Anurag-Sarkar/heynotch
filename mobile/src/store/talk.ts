// What you say to Notch from this app, with the steps it takes and its answer, shown live until the server's own
// copy of the conversation catches up (Chats shows the server's messages; see ThreadScreen for how they merge).
// Each exchange remembers the view it was sent from (`scope`): an open conversation or a new chat.
import { Platform } from 'react-native';
import { connection } from '../connection';
import * as haptics from '../native/haptics';
import { speakReply } from '../native/speech';
import { type Step, applyResult, settle, stepFromTool, stepsFromNames } from '../steps';
import { createStore, useStore } from './store';

export type Exchange = {
  askId: string;
  scope: string;
  sentAt: number;          // ms
  text: string;            // what you typed, or the transcript of what you said
  voice?: boolean;
  transcribing?: boolean;
  steps: Step[];
  answer?: string;
  error?: string;
  done: boolean;
};

type TalkState = { exchanges: Exchange[] };

const MAX = 100;
export const talk = createStore<TalkState>({ exchanges: [] });
export const useTalk = () => useStore(talk);

/** Where a message typed here comes from, in the server's words. */
export const OWN_SOURCE = Platform.OS === 'web' ? 'web' : 'phone';

export function resetTalk() {
  talk.set({ exchanges: [] });
}

function add(ex: Exchange) {
  talk.set((s) => ({ exchanges: [...s.exchanges, ex].slice(-MAX) }));
}

function update(askId: string, fn: (e: Exchange) => Exchange) {
  talk.set((s) => {
    const i = s.exchanges.findIndex((e) => e.askId === askId);
    if (i < 0) return s;
    const next = fn(s.exchanges[i]);
    if (next === s.exchanges[i]) return s;
    const exchanges = s.exchanges.slice();
    exchanges[i] = next;
    return { exchanges };
  });
}

/** Send a typed message. False if not connected (the text stays in the composer). */
export function sendText(text: string, scope: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const id = connection.ask(t);
  if (!id) {
    haptics.warn();
    return false;
  }
  haptics.send();
  add({ askId: id, scope, sentAt: Date.now(), text: t, steps: [], done: false });
  return true;
}

/** Send a voice message (base64 WAV). The bubble fills in when the transcript arrives.
 *  liveId: it was streamed while he talked (startVoice), so the server only needs "that's it". */
export function sendAudio(base64: string, scope: string, liveId?: string | null): boolean {
  const id = (liveId && connection.voiceEnd(liveId, base64)) || connection.askAudio(base64);
  if (!id) {
    haptics.warn();
    return false;
  }
  haptics.send();
  add({ askId: id, scope, sentAt: Date.now(), text: '', voice: true, transcribing: true, steps: [], done: false });
  return true;
}

/** The mic button pressed: stream what it hears to Notch while he talks. Null = not connected. */
export function startVoice(): string | null {
  return connection.voiceStart();
}

export function voiceChunk(id: string, pcm: string) {
  connection.voiceChunk(id, pcm);
}

export function cancelVoice(id: string) {
  connection.voiceCancel(id);
}

connection.on('transcript', ({ id, text }) => {
  update(id, (e) => ({ ...e, text: text.trim(), transcribing: false }));
});

// tool steps arriving while an answer is pending belong to the newest pending exchange
connection.on('activity', (a) => {
  const pending = talk.get().exchanges.filter((e) => !e.done);
  if (!pending.length) return;
  const askId = pending[pending.length - 1].askId;
  if (a.kind === 'tool') {
    const step = stepFromTool(a.text);
    if (step) update(askId, (e) => ({ ...e, steps: [...e.steps, step] }));
  } else if (a.kind === 'result' || a.kind === 'error') {
    update(askId, (e) => {
      const steps = applyResult(e.steps, a.kind, a.text);
      return steps ? { ...e, steps } : e;
    });
  }
});

connection.on('answer', (a) => {
  const ex = talk.get().exchanges.find((e) => e.askId === a.id);
  if (!ex || ex.done) return; // not ours, or already settled
  update(a.id, (e) => ({
    ...e,
    done: true,
    transcribing: false,
    steps: e.steps.length ? settle(e.steps) : a.tools?.length ? stepsFromNames(a.tools) : [],
    answer: a.error ? undefined : a.text?.trim() || undefined,
    error: a.error,
  }));
  if (a.error) {
    haptics.warn();
  } else {
    haptics.receive();
    if (a.text) speakReply(a.text);
  }
});

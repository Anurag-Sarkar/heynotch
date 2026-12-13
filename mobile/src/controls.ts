// The app's controls (PROTOCOL.md section 3): cancel and edit what Notch keeps track of, act on alerts, quiet
// hours and alert types, automations, the robot, pins, deleting and handing off conversations, the morning brief.
// Every change shows at once (optimistic) and the server's broadcast (`tracking_changed`, `alert_update`, …)
// brings the real state. Replies that say something went wrong become a short notice.
import {
  type AlertPrefs,
  type Automation,
  type Job,
  type NotchAlert,
  type Reminder,
  type Tracking,
  type Watch,
  connection,
} from './connection';
import * as haptics from './native/haptics';
import { dismissBriefFor, markDismissed } from './store/local';
import { showNotice } from './store/notice';
import { createStore, useStore } from './store/store';

/** What's waiting on the server: `alert:<id>` -> action, `robot` -> mute/restart, `run:<id>`, `handoff:<id>`. */
export const pending = createStore<Record<string, string>>({});
export const usePending = () => useStore(pending);

/** The last alert_result per alert id (true = it worked), so a reply box knows whether to empty itself. */
export const alertResults = createStore<Record<string, boolean>>({});

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const PENDING_MS = 15_000;

function setPending(key: string, what: string, onTimeout?: () => void) {
  pending.set((p) => ({ ...p, [key]: what }));
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      if (pending.get()[key] === undefined) return;
      clearPending(key);
      (onTimeout ?? (() => showNotice("Notch didn't answer. Try again.", 'error')))();
    }, PENDING_MS),
  );
}

function clearPending(key: string) {
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (pending.get()[key] === undefined) return;
  pending.set((p) => {
    const { [key]: _gone, ...rest } = p;
    return rest;
  });
}

function offline(): false {
  haptics.warn();
  showNotice("Notch isn't connected right now.", 'error');
  return false;
}

function send(msg: Record<string, unknown>): boolean {
  return connection.send(msg) || offline();
}

const secs = (ms: number) => Math.round(ms / 1000);

// ---------------- keeping track of ----------------

function patchTracking(fn: (t: Tracking) => Tracking) {
  connection.store.set((s) => (s.tracking ? { ...s, tracking: fn(s.tracking) } : s));
}

function track(action: string, fields: Record<string, unknown>, optimistic: (t: Tracking) => Tracking): boolean {
  if (!send({ type: 'track', action, ...fields })) return false;
  haptics.tap();
  patchTracking(optimistic);
  return true;
}

export function cancelReminder(r: Reminder) {
  return track('cancel_reminder', { id: r.id }, (t) => ({ ...t, reminders: t.reminders.filter((x) => x.id !== r.id) }));
}

export function updateReminder(r: Reminder, change: { at?: number; text?: string }) {
  const fields: Record<string, unknown> = { id: r.id };
  if (change.at !== undefined) fields.at = secs(change.at);
  if (change.text !== undefined) fields.text = change.text;
  return track('update_reminder', fields, (t) => ({
    ...t,
    reminders: t.reminders.map((x) => (x.id === r.id ? { ...x, ...change } : x)),
  }));
}

export function stopWatch(w: Watch) {
  return track('stop_watch', { id: w.id }, (t) => ({ ...t, watching: t.watching.filter((x) => x.id !== w.id) }));
}

export function updateWatch(w: Watch, change: { words?: string[]; sayAloud?: boolean; chat?: string }) {
  const fields: Record<string, unknown> = { id: w.id };
  if (change.chat !== undefined) fields.chat = change.chat;
  if (change.words !== undefined) fields.words = change.words;
  if (change.sayAloud !== undefined) fields.say_aloud = change.sayAloud;
  return track('update_watch', fields, (t) => ({
    ...t,
    watching: t.watching.map((x) =>
      x.id === w.id
        ? {
            ...x,
            ...(change.words !== undefined ? { words: change.words } : {}),
            ...(change.sayAloud !== undefined ? { sayAloud: change.sayAloud } : {}),
          }
        : x,
    ),
  }));
}

export function forgetNote(index: number, text: string) {
  return track('forget_note', { index, text }, (t) => ({ ...t, notes: t.notes.filter((_, i) => i !== index) }));
}

export function updateNote(index: number, text: string, newText: string) {
  return track('update_note', { index, text, new_text: newText }, (t) => ({
    ...t,
    notes: t.notes.map((n, i) => (i === index ? newText : n)),
  }));
}

export function stopJob(j: Job) {
  return track('stop_job', { computer: j.computer, id: j.id }, (t) => ({
    ...t,
    jobs: t.jobs.map((x) => (x.id === j.id ? { ...x, status: 'stopping', line: 'Stopping…' } : x)),
  }));
}

export function toggleRule(w: Watch, enabled: boolean) {
  return track('toggle_rule', { computer: w.computer, id: w.ruleId || w.id, enabled }, (t) => ({
    ...t,
    watching: t.watching.map((x) => (x.id === w.id ? { ...x, enabled } : x)),
  }));
}

export function setSource(w: Watch, enabled: boolean) {
  if (!w.source) return false;
  return track('source', { source: w.source, enabled }, (t) => ({
    ...t,
    watching: t.watching.map((x) => (x.id === w.id ? { ...x, enabled } : x)),
  }));
}

const TRACK_FAIL: Record<string, string> = {
  cancel_reminder: "Couldn't cancel the reminder",
  update_reminder: "Couldn't change the reminder",
  stop_watch: "Couldn't stop watching",
  update_watch: "Couldn't change what Notch watches",
  forget_note: "Couldn't forget that",
  update_note: "Couldn't change the note",
  stop_job: "Couldn't stop the job",
  toggle_rule: "Couldn't switch the rule",
  source: "Couldn't change that",
};

// ---------------- alerts ----------------

/** allow / deny / reply (text) / retry / snooze (minutes). Dismiss has its own call. */
export function alertAction(a: NotchAlert, action: string, extra: { text?: string; minutes?: number } = {}): boolean {
  const key = `alert:${a.id}`;
  if (pending.get()[key]) return false;
  if (!send({ type: 'alert_action', id: a.id, action, ...extra })) return false;
  haptics.tap();
  setPending(key, action);
  return true;
}

export function dismissAlert(a: NotchAlert): boolean {
  if (!send({ type: 'alert_action', id: a.id, action: 'dismiss' })) return false;
  haptics.tap();
  markDismissed(a.id);
  connection.store.set((s) => ({ ...s, alerts: (s.alerts ?? []).filter((x) => x.id !== a.id) }));
  return true;
}

// ---------------- quiet hours and alert types ----------------

/** Quiet until `ms` (0 = off). */
export function setQuiet(ms: number): boolean {
  if (!send({ type: 'quiet', until: ms ? secs(ms) : 0 })) return false;
  haptics.tap();
  connection.store.set((s) => ({ ...s, quietUntil: ms }));
  return true;
}

export function setAlertPrefs(prefs: AlertPrefs): boolean {
  if (!send({ type: 'alert_prefs', prefs })) return false;
  haptics.select();
  connection.store.set((s) => ({ ...s, alertPrefs: prefs }));
  return true;
}

// ---------------- automations ----------------

function patchAutomations(fn: (l: Automation[]) => Automation[]) {
  connection.store.set((s) => (s.automations ? { ...s, automations: fn(s.automations) } : s));
}

/** New when `item.id` is missing. */
export function saveAutomation(item: Record<string, unknown>): boolean {
  if (!send({ type: 'automation_save', item })) return false;
  haptics.tap();
  return true;
}

export function toggleAutomation(a: Automation, enabled: boolean): boolean {
  const { last_run: _lr, ...raw } = a.raw as Record<string, unknown> & { last_run?: unknown };
  if (!send({ type: 'automation_save', item: { ...raw, id: a.id, enabled } })) return false;
  haptics.select();
  patchAutomations((l) => l.map((x) => (x.id === a.id ? { ...x, enabled, raw: { ...x.raw, enabled } } : x)));
  return true;
}

export function deleteAutomation(a: Automation): boolean {
  if (!send({ type: 'automation_delete', id: a.id })) return false;
  haptics.tap();
  patchAutomations((l) => l.filter((x) => x.id !== a.id));
  return true;
}

export function runAutomation(a: Automation): boolean {
  if (!send({ type: 'automation_run', id: a.id })) return false;
  haptics.tap();
  setPending(`run:${a.id}`, 'run');
  return true;
}

// ---------------- the robot ----------------

export function setMute(muted: boolean): boolean {
  if (!send({ type: 'robot', mute: muted })) return false;
  haptics.select();
  connection.store.set((s) => (s.robot ? { ...s, robot: { ...s.robot, muted } } : s));
  setPending('robot', muted ? 'mute' : 'unmute');
  return true;
}

/** When a restart was asked for (ms): while the robot is offline soon after, it's "restarting", not "offline". */
export const restartedAt = createStore(0);
export const useRestartedAt = () => useStore(restartedAt);
export const RESTART_MS = 90_000;

export function restartRobot(): boolean {
  if (!send({ type: 'robot', restart: true })) return false;
  haptics.tap();
  restartedAt.set(Date.now());
  setPending('robot', 'restart');
  showNotice('Restarting the robot. It takes about half a minute.');
  return true;
}

// ---------------- chats ----------------

/** Pin one of Notch's replies (`t` = the message's time as the server sent it, unix seconds). */
export function pinMessage(conversation: string, t: number, text: string): boolean {
  if (!send({ type: 'pin', conversation, t, text })) return false;
  haptics.tap();
  showNotice('Pinned');
  return true;
}

export function unpin(id: string): boolean {
  if (!send({ type: 'unpin', id })) return false;
  haptics.tap();
  connection.store.set((s) => (s.pins ? { ...s, pins: s.pins.filter((p) => p.id !== id) } : s));
  return true;
}

export function deleteConversation(id: string): boolean {
  if (!send({ type: 'conversation_delete', id })) return false;
  haptics.tap();
  connection.store.set((s) => ({
    ...s,
    conversations: s.conversations ? s.conversations.filter((c) => c.id !== id) : s.conversations,
    pins: s.pins ? s.pins.filter((p) => p.conversation !== id) : s.pins,
  }));
  return true;
}

/** Claude Code (or Codex) on that computer carries the conversation on; its result comes back as a job alert. */
export function handoff(id: string, computer?: string): boolean {
  if (!send({ type: 'conversation_handoff', id, ...(computer ? { computer } : {}) })) return false;
  haptics.tap();
  setPending(`handoff:${id}`, computer ?? 'any');
  return true;
}

// ---------------- the morning brief ----------------

export function dismissBrief(date: string) {
  haptics.tap();
  dismissBriefFor(date || new Date().toDateString());
}

// ---------------- what the server says back ----------------

const short = (s: unknown) => String(s ?? '').trim().replace(/\.$/, '');

connection.on('control', (m) => {
  switch (m.type) {
    case 'track_result':
      if (m.ok === false) {
        haptics.warn();
        const why = short(m.error);
        showNotice(`${TRACK_FAIL[String(m.action)] ?? "That didn't work"}${why ? `: ${why}` : ''}.`, 'error');
        connection.requestTracking(); // put back what we changed too early
      }
      break;
    case 'alert_result': {
      alertResults.set((r) => ({ ...r, [String(m.id)]: m.ok !== false }));
      clearPending(`alert:${m.id}`);
      if (m.ok === false) {
        haptics.warn();
        showNotice(short(m.error) ? `${short(m.error)}.` : "That didn't work.", 'error');
        connection.requestAlerts();
      } else if (m.text) {
        showNotice(String(m.text));
      }
      break;
    }
    case 'alert_update': {
      const id = m.alert?.id ?? m.id;
      if (id != null) clearPending(`alert:${id}`);
      break;
    }
    case 'automation_result':
      clearPending(`run:${m.id}`);
      if (m.ok === false) haptics.warn();
      showNotice(String(m.text || (m.ok === false ? "That automation didn't run." : 'Done.')), m.ok === false ? 'error' : 'info');
      break;
    case 'handoff_result': {
      Object.keys(pending.get())
        .filter((k) => k.startsWith('handoff:'))
        .forEach(clearPending);
      if (m.ok === false) haptics.warn();
      showNotice(String(m.text || (m.ok === false ? "Couldn't hand it over." : 'Handed over.')), m.ok === false ? 'error' : 'info', 5000);
      break;
    }
    case 'robot':
      clearPending('robot');
      break;
    case 'conversation_deleted':
      if (m.ok === false) {
        haptics.warn();
        showNotice("Couldn't delete that conversation.", 'error');
      }
      break;
    default:
      break;
  }
});

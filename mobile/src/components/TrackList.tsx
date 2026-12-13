// Home's "Keeping track of": reminders and timers, what Notch watches, notes and running jobs, each one changeable
// where it is. Phone: swipe left for the main actions or long-press for all of them; web: the ⋯ at the end of a row.
// Switches for the built-in sources and folder rules. Anything that removes something asks first.
import { type ReactNode, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { type Automation, type AutomationShort, type Job, type Reminder, type Watch, connection, useOnline } from '../connection';
import {
  cancelReminder,
  forgetNote,
  runAutomation,
  setSource,
  stopJob,
  stopWatch,
  toggleAutomation,
  toggleRule,
  usePending,
  updateNote,
  updateReminder,
  updateWatch,
} from '../controls';
import { automationTitle, computerLabel, describeWhen } from '../format';
import { confirm } from '../native/confirm';
import { createStore, useStore } from '../store/store';
import { countdown, useNow, when } from '../time';
import { HOUR, MIN, tomorrowAt9 } from '../timeparse';
import { type as t, useTheme } from '../theme';
import { Card, Field, FieldLabel, Hairline, SectionHead } from './Card';
import { Choice, PrimaryButton, Toggle } from './Controls';
import { Icon, type IconName } from './Icon';
import { Sheet } from './Sheet';
import { Spinner } from './StepRow';
import { OFFLINE_NOTE, type RowAction, SwipeRow } from './SwipeRow';
import { WhenPicker } from './WhenPicker';

const NOTES_PREVIEW = 3;
const SOON_MS = 3_600_000; // timers closer than this count down live

// A built-in source switched off here stays on the list (dimmed) even if the server drops it, so it can be
// switched back on from the same place.
const ghosts = createStore<Watch[]>([]);

function switchSource(w: Watch, on: boolean) {
  if (!setSource(w, on)) return;
  ghosts.set((g) => (on ? g.filter((x) => x.id !== w.id) : [...g.filter((x) => x.id !== w.id), { ...w, enabled: false }]));
}

function TrackRow({
  icon,
  glyph,
  title,
  sub,
  right,
  lines = 1,
  dim,
}: {
  icon?: IconName;
  glyph?: ReactNode;
  title: string;
  sub?: string;
  right?: ReactNode;
  lines?: number;
  dim?: boolean;
}) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 9, minHeight: 44 }}>
      <View style={{ width: 22, alignItems: 'center' }}>
        {glyph ?? (icon ? <Icon name={icon} size={19} color={dim ? c.ink3 : c.ink2} /> : null)}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[t.body, { fontSize: 15, lineHeight: 20, color: dim ? c.ink3 : c.ink }]} numberOfLines={lines}>
          {title}
        </Text>
        {sub ? (
          <Text style={[t.small, { color: c.ink3, marginTop: 1 }]} numberOfLines={2}>
            {sub}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  );
}

// ---------------- rows ----------------

function ReminderRow({ r, now, onEdit }: { r: Reminder; now: number; onEdit: () => void }) {
  const { c } = useTheme();
  const live = r.kind === 'timer' && r.at > now && r.at - now < SOON_MS;
  const what = r.kind === 'timer' ? 'timer' : 'reminder';
  const cancel = async () => {
    const ok = await confirm(
      `Cancel this ${what}?`,
      r.kind === 'timer' ? `“${r.text}” won't go off.` : `Notch won't remind you to “${r.text}”.`,
      `Cancel ${what}`,
      true,
      'Keep',
    );
    if (ok) cancelReminder(r);
  };
  const actions: RowAction[] = [
    { key: 'time', label: 'Change time', icon: 'clock', onPress: onEdit },
    { key: 'edit', label: 'Edit', icon: 'edit', onPress: onEdit },
    { key: 'cancel', label: 'Cancel', icon: 'trash', destructive: true, onPress: cancel },
  ];
  const at = r.at ? when(r.at, now) : '';
  const long = at.length > 9; // "Tomorrow 10:00 AM" goes under the text, "8:30 PM" stays on the right
  return (
    <SwipeRow actions={actions} swipe={[actions[1], actions[2]]} title={r.text} onPress={onEdit} label={`${r.text}, ${at}`}>
      <TrackRow
        icon={r.kind === 'timer' ? 'timer' : 'bell'}
        title={r.text}
        sub={!live && long ? at : undefined}
        lines={2}
        right={
          live ? (
            <Text
              accessibilityLabel={`${countdown(r.at, now)} left`}
              style={[t.body, { fontSize: 15, color: c.ink, fontVariant: ['tabular-nums'] }]}
            >
              {countdown(r.at, now)}
            </Text>
          ) : at && !long ? (
            <Text style={[t.small, { color: c.ink2 }]}>{at}</Text>
          ) : null
        }
      />
    </SwipeRow>
  );
}

const WATCH: Record<string, { icon: IconName; fallback: string }> = {
  whatsapp: { icon: 'whatsapp', fallback: 'WhatsApp chat' },
  printer: { icon: 'printer', fallback: 'Print farm' },
  folder: { icon: 'folder', fallback: 'Folder rule' },
};

const cap = (x: string) => (x ? x.charAt(0).toUpperCase() + x.slice(1) : x);

/** "Mom", not "WhatsApp: Mom" (the icon already says WhatsApp) */
export function watchTitle(w: Watch): string {
  const k = WATCH[w.kind] ?? { fallback: 'Watching' };
  if (w.kind === 'whatsapp' && !w.source && w.chat) return w.chat;
  return w.title.replace(/^WhatsApp:\s*/i, '') || k.fallback;
}

function watchSub(w: Watch): string {
  if (w.detail) return cap(w.detail);
  if (w.kind !== 'whatsapp' || w.source) return '';
  const words = w.words?.length ? `Only when it mentions ${w.words.join(', ')}` : w.words ? 'Every message' : '';
  return [words, w.sayAloud ? 'Says it aloud' : ''].filter(Boolean).join(' · ');
}

function WatchRow({ w, onEdit }: { w: Watch; onEdit: () => void }) {
  const s = useStore(connection.store);
  const online = useOnline();
  const k = WATCH[w.kind] ?? { icon: 'eye' as IconName, fallback: 'Watching' };
  const title = watchTitle(w);

  // the built-in sources and folder rules: a switch
  if (w.removable && (w.source || w.kind === 'folder')) {
    const isRule = !w.source;
    const flip = (on: boolean) => (isRule ? toggleRule(w, on) : switchSource(w, on));
    const where = isRule ? computerLabel(w.computer, s.computers) : '';
    const sub = w.enabled
      ? [cap(w.detail), where && !w.detail.includes(where) ? where : ''].filter(Boolean).join(' · ')
      : isRule
        ? `Off${where ? ` · ${where}` : ''}`
        : 'Off';
    // the switch is the action: no swipe or ⋯ needed
    return (
      <TrackRow
        icon={k.icon}
        title={title}
        sub={sub}
        dim={!w.enabled}
        right={<Toggle value={w.enabled} onChange={flip} disabled={!online} label={`${title}: ${w.enabled ? 'on' : 'off'}`} />}
      />
    );
  }

  // a WhatsApp chat he asked Notch to watch
  if (w.removable && w.kind === 'whatsapp') {
    const stop = async () => {
      const ok = await confirm(
        `Stop watching ${title}?`,
        "Notch won't tell you about new messages there any more.",
        'Stop watching',
      );
      if (ok) stopWatch(w);
    };
    const actions: RowAction[] = [
      { key: 'edit', label: 'Edit', icon: 'edit', onPress: onEdit },
      { key: 'stop', label: 'Stop watching', icon: 'close', destructive: true, onPress: stop },
    ];
    return (
      <SwipeRow actions={actions} title={title} onPress={onEdit} label={title}>
        <TrackRow icon={k.icon} title={title} sub={watchSub(w)} />
      </SwipeRow>
    );
  }

  return <TrackRow icon={k.icon} title={title} sub={watchSub(w)} />;
}

function NoteRow({ note, index, onEdit }: { note: string; index: number; onEdit: () => void }) {
  const forget = async () => {
    const ok = await confirm('Forget this?', `“${note}”`, 'Forget');
    if (ok) forgetNote(index, note);
  };
  const actions: RowAction[] = [
    { key: 'edit', label: 'Edit', icon: 'edit', onPress: onEdit },
    { key: 'forget', label: 'Forget', icon: 'trash', destructive: true, onPress: forget },
  ];
  return (
    <SwipeRow actions={actions} title={note} onPress={onEdit} label={note}>
      <TrackRow icon="bookmark" title={note} lines={2} />
    </SwipeRow>
  );
}

function JobRow({ j }: { j: Job }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const where = computerLabel(j.computer, s.computers);
  const glyph =
    j.status === 'failed' ? (
      <Icon name="cross" size={15} color={c.danger} strokeWidth={2} />
    ) : j.status === 'done' ? (
      <Icon name="check" size={15} color={c.ok} strokeWidth={2} />
    ) : j.status === 'stopped' ? (
      <Icon name="stop" size={13} color={c.ink3} />
    ) : (
      <Spinner color={c.ink2} />
    );
  const sub = [j.brain, j.line || where].filter(Boolean).join(' · ');
  const row = <TrackRow glyph={glyph} title={j.task} sub={sub} />;
  if (!(j.status === 'running' || j.status === 'queued') || !j.computer) return row;
  const stop = async () => {
    const ok = await confirm('Stop this job?', `${j.task}${where ? ` (on ${where})` : ''}`, 'Stop job', true, 'Keep going');
    if (ok) stopJob(j);
  };
  return (
    <SwipeRow actions={[{ key: 'stop', label: 'Stop', icon: 'stop', destructive: true, onPress: stop }]} title={j.task} label={j.task}>
      {row}
    </SwipeRow>
  );
}

// ---------------- editors ----------------

/** Save, greyed out with a note while Notch can't be reached (nothing is queued). */
function SaveButton({ onPress, disabled, top = 16 }: { onPress: () => void; disabled: boolean; top?: number }) {
  const { c } = useTheme();
  const online = useOnline();
  return (
    <>
      <PrimaryButton label="Save" onPress={onPress} disabled={disabled || !online} style={{ marginTop: top, height: 48 }} />
      {!online ? <Text style={[t.small, { color: c.ink3, marginTop: 8, textAlign: 'center' }]}>{OFFLINE_NOTE}</Text> : null}
    </>
  );
}

function ReminderEditor({ r, onClose }: { r: Reminder; onClose: () => void }) {
  const { c } = useTheme();
  const [text, setText] = useState(r.text);
  const [at, setAt] = useState<number | null>(r.at || null);
  const [base] = useState(() => Math.max(r.at || 0, Date.now()));
  const presets = [
    { label: '+10 min', ms: base + 10 * MIN },
    { label: '+1 h', ms: base + HOUR },
    { label: 'Tomorrow 9:00', ms: tomorrowAt9() },
  ];
  const textChanged = text.trim() && text.trim() !== r.text;
  const timeChanged = at !== null && at !== r.at;
  const valid = at !== null && at > Date.now();
  const canSave = (textChanged || timeChanged) && (!timeChanged || valid);
  const save = () => {
    if (!canSave) return;
    if (updateReminder(r, { ...(timeChanged ? { at: at! } : {}), ...(textChanged ? { text: text.trim() } : {}) })) onClose();
  };
  return (
    <>
      <FieldLabel>{r.kind === 'timer' ? 'Timer' : 'Remind me to'}</FieldLabel>
      <Field value={text} onChangeText={setText} placeholder="What it's for" accessibilityLabel="Text" returnKeyType="done" />
      <FieldLabel>When</FieldLabel>
      <WhenPicker value={at} onChange={setAt} presets={presets} initial={r.at || undefined} prefix="Goes off" onSubmit={save} />
      <SaveButton onPress={save} disabled={!canSave} top={14} />
      {r.at ? (
        <Text style={[t.tiny, { color: c.ink3, marginTop: 10, textAlign: 'center' }]}>{`Now ${when(r.at)}`}</Text>
      ) : null}
    </>
  );
}

function WatchEditor({ w, onClose }: { w: Watch; onClose: () => void }) {
  const { c } = useTheme();
  const [only, setOnly] = useState(!!w.words?.length);
  const [words, setWords] = useState((w.words ?? []).join(', '));
  const [say, setSay] = useState(!!w.sayAloud);
  const list = words
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  const changed =
    say !== !!w.sayAloud || (only ? list.join('|') !== (w.words ?? []).join('|') : !!w.words?.length || w.words === null);
  const canSave = changed && (!only || list.length > 0);
  const save = () => {
    if (!canSave) return;
    if (updateWatch(w, { words: only ? list : [], sayAloud: say })) onClose();
  };
  return (
    <>
      <FieldLabel>Tell me about</FieldLabel>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Choice label="Every message" selected={!only} onPress={() => setOnly(false)} />
        <Choice label="Only when it mentions…" selected={only} onPress={() => setOnly(true)} />
      </View>
      {only ? (
        <>
          <FieldLabel>Words, separated by commas</FieldLabel>
          <Field
            value={words}
            onChangeText={setWords}
            placeholder="harness, drawings"
            accessibilityLabel="Words to listen for"
            autoCapitalize="none"
            autoFocus={!w.words?.length}
            returnKeyType="done"
            onSubmitEditing={save}
          />
        </>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 20 }}>
        <View style={{ flex: 1 }}>
          <Text style={[t.body, { color: c.ink }]}>Say it aloud</Text>
          <Text style={[t.small, { color: c.ink3 }]}>The robot reads new messages out.</Text>
        </View>
        <Toggle value={say} onChange={setSay} label="Say it aloud" />
      </View>
      <SaveButton onPress={save} disabled={!canSave} top={22} />
    </>
  );
}

function NoteEditor({ note, index, onClose }: { note: string; index: number; onClose: () => void }) {
  const [text, setText] = useState(note);
  const canSave = !!text.trim() && text.trim() !== note;
  const save = () => {
    if (canSave && updateNote(index, note, text.trim())) onClose();
  };
  const online = useOnline();
  return (
    <>
      <FieldLabel>Notch remembers</FieldLabel>
      <Field
        value={text}
        onChangeText={setText}
        multiline
        autoFocus={online}
        accessibilityLabel="Note"
        placeholder="Something to remember"
      />
      <SaveButton onPress={save} disabled={!canSave} />
    </>
  );
}

// ---------------- automations (Settings > Automations has the full editor) ----------------

function AutomationRow({ a, full }: { a: AutomationShort; full: Automation | undefined }) {
  const { c } = useTheme();
  const online = useOnline();
  const pend = usePending();
  const running = !!pend[`run:${a.id}`];
  const title = automationTitle(a.title || full?.title || '') || (a.kind === 'trigger' ? 'Trigger' : 'Schedule');
  // switching one needs the whole automation (saving sends it back as it is, with `enabled` flipped)
  const actions: RowAction[] = full
    ? [
        { key: 'run', label: 'Run now', icon: 'play', onPress: () => runAutomation(full) },
        {
          key: 'toggle',
          label: a.enabled ? 'Turn off' : 'Turn on',
          icon: 'power',
          onPress: () => toggleAutomation(full, !a.enabled),
        },
      ]
    : [];
  const row = (
    <TrackRow
      icon={a.kind === 'trigger' ? 'bolt' : 'clock'}
      title={title}
      sub={full ? describeWhen(full) : a.enabled ? undefined : 'Off'}
      dim={!a.enabled}
      right={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {running ? <Spinner color={c.ink2} /> : null}
          {full ? (
            <Toggle
              value={a.enabled}
              onChange={(v) => toggleAutomation(full, v)}
              disabled={!online}
              label={`${title}: ${a.enabled ? 'on' : 'off'}`}
            />
          ) : null}
        </View>
      }
    />
  );
  return actions.length ? (
    <SwipeRow actions={actions} swipe={[actions[0]]} title={title} label={title}>
      {row}
    </SwipeRow>
  ) : (
    row
  );
}

type Editing = { kind: 'reminder'; r: Reminder } | { kind: 'watch'; w: Watch };

function Groups({ groups }: { groups: { key: string; label: string; body: ReactNode }[] }) {
  const { c } = useTheme();
  return (
    <Card>
      {groups.map((g, i) => (
        <View key={g.key}>
          {i > 0 ? <Hairline /> : null}
          <Text style={[t.tiny, { color: c.ink3, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 2 }]}>{g.label}</Text>
          {g.body}
          <View style={{ height: 6 }} />
        </View>
      ))}
    </Card>
  );
}

// ---------------- Keeping track of ----------------

/** Reminders and timers, watched chats, running jobs, the built-in sources and folder rules, and automations. */
export function Keeping({ active }: { active: boolean }) {
  const s = useStore(connection.store);
  const { c } = useTheme();
  const ghostList = useStore(ghosts);
  const tr = s.tracking;
  const [editing, setEditing] = useState<Editing | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const soon = !!tr?.reminders.some((r) => r.kind === 'timer' && r.at > Date.now() && r.at - Date.now() < SOON_MS);
  const now = useNow(soon ? 1000 : 30_000, active);

  const edit = (e: Editing) => {
    setEditing(e);
    setSheetOpen(true);
  };
  const closeSheet = () => setSheetOpen(false);

  if (s.unsupported.includes('tracking') || !tr) return null;

  const reminders = tr.reminders.slice().sort((a, b) => (a.at || Infinity) - (b.at || Infinity));
  const all = [...tr.watching, ...ghostList.filter((g) => !tr.watching.some((w) => w.id === g.id))];
  const switched = all.filter((w) => w.removable && (w.source || w.kind === 'folder'));
  const watching = all.filter((w) => !switched.includes(w));
  // the full automations (Settings fetched them) give the schedule and the switch; tracking's list is the fallback
  const autos: AutomationShort[] = s.automations ?? tr.automations;

  const groups: { key: string; label: string; body: ReactNode }[] = [];
  if (reminders.length)
    groups.push({
      key: 'reminders',
      label: reminders.some((r) => r.kind === 'timer') ? 'Reminders and timers' : 'Reminders',
      body: reminders.map((r) => <ReminderRow key={r.id} r={r} now={now} onEdit={() => edit({ kind: 'reminder', r })} />),
    });
  if (watching.length)
    groups.push({
      key: 'watching',
      label: 'Watching',
      body: watching.map((w) => <WatchRow key={w.id} w={w} onEdit={() => edit({ kind: 'watch', w })} />),
    });
  if (tr.jobs.length) groups.push({ key: 'jobs', label: 'Working on', body: tr.jobs.map((j) => <JobRow key={`${j.computer}-${j.id}`} j={j} />) });
  if (switched.length) {
    const rules = switched.some((w) => w.kind === 'folder');
    const sources = switched.some((w) => !!w.source);
    groups.push({
      key: 'switched',
      label: rules && sources ? 'Sources and folder rules' : rules ? 'Folder rules' : 'Sources',
      body: switched.map((w) => <WatchRow key={w.id} w={w} onEdit={() => {}} />),
    });
  }
  if (autos.length)
    groups.push({
      key: 'automations',
      label: 'Automations',
      body: autos.map((a) => <AutomationRow key={a.id} a={a} full={s.automations?.find((x) => x.id === a.id)} />),
    });

  const sheetTitle =
    editing?.kind === 'reminder' ? (editing.r.kind === 'timer' ? 'Timer' : 'Reminder') : editing ? watchTitle(editing.w) : '';

  return (
    <View style={{ marginTop: 30 }}>
      <SectionHead label="Keeping track of" />
      {groups.length ? (
        <Groups groups={groups} />
      ) : (
        <Text style={[t.small, { color: c.ink3, paddingHorizontal: 4 }]}>
          Nothing to keep track of right now. Ask Notch to remind you or to watch a chat.
        </Text>
      )}

      <Sheet visible={sheetOpen && !!editing} onClose={closeSheet} title={sheetTitle}>
        {editing?.kind === 'reminder' ? (
          <ReminderEditor key={editing.r.id} r={editing.r} onClose={closeSheet} />
        ) : editing?.kind === 'watch' ? (
          <WatchEditor key={editing.w.id} w={editing.w} onClose={closeSheet} />
        ) : null}
      </Sheet>
    </View>
  );
}

// ---------------- Remembering ----------------

/** What he asked Notch to remember: edit or forget each one. */
export function Remembering() {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const tr = s.tracking;
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<{ note: string; index: number } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  if (s.unsupported.includes('tracking') || !tr) return null;

  const notesAll = tr.notes.map((n, i) => ({ n, i })).filter((x) => x.n);
  const notes = all ? notesAll : notesAll.slice(0, NOTES_PREVIEW);
  const folders = tr.watching.some((w) => w.kind === 'folder');
  const closeSheet = () => setSheetOpen(false);

  return (
    <View style={{ marginTop: 30 }}>
      <SectionHead
        label="Remembering"
        right={
          notesAll.length > NOTES_PREVIEW ? (
            <Pressable accessibilityRole="button" onPress={() => setAll((v) => !v)} hitSlop={10}>
              <Text style={[t.small, { color: c.ink2, fontWeight: '500' }]}>{all ? 'Show less' : `See all ${notesAll.length}`}</Text>
            </Pressable>
          ) : null
        }
      />
      {notesAll.length ? (
        <Card>
          <View style={{ paddingVertical: 6 }}>
            {notes.map(({ n, i }) => (
              <NoteRow
                key={`${i}-${n.slice(0, 12)}`}
                note={n}
                index={i}
                onEdit={() => {
                  setEditing({ note: n, index: i });
                  setSheetOpen(true);
                }}
              />
            ))}
          </View>
        </Card>
      ) : (
        <Text style={[t.small, { color: c.ink3, paddingHorizontal: 4 }]}>
          Nothing yet. Tell Notch “remember that…” and it shows up here.
        </Text>
      )}
      {tr.saved ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, paddingHorizontal: 4 }}>
          <Icon name="saved" size={14} color={c.ink3} />
          <Text style={[t.tiny, { color: c.ink3, flexShrink: 1 }]}>
            {folders ? 'Saved on Notch. Folder rules are kept on their computer.' : 'Saved on Notch'}
          </Text>
        </View>
      ) : null}

      <Sheet visible={sheetOpen && !!editing} onClose={closeSheet} title="Note">
        {editing ? <NoteEditor key={`${editing.index}`} note={editing.note} index={editing.index} onClose={closeSheet} /> : null}
      </Sheet>
    </View>
  );
}

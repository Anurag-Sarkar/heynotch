// Settings > Automations: schedules ("weekdays at 9:30, start work") and triggers ("when a print finishes, tell me")
// that run on the Notch server. Switch one on or off, run it now, edit or delete it, or make a new one.
// Notch can also make them by voice.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Field, FieldLabel } from '../components/Card';
import { Choice, IconButton, PrimaryButton, TextButton, Toggle } from '../components/Controls';
import { Section } from '../components/Group';
import { Icon } from '../components/Icon';
import { Sheet } from '../components/Sheet';
import { Spinner } from '../components/StepRow';
import { OFFLINE_NOTE, type RowAction, SwipeRow } from '../components/SwipeRow';
import { TimeField } from '../components/TimeField';
import { type Automation, connection, useOnline } from '../connection';
import { deleteAutomation, runAutomation, saveAutomation, toggleAutomation, usePending } from '../controls';
import { automationTitle, clockText, computerLabel, describeAction, describeWhen } from '../format';
import { confirm } from '../native/confirm';
import { useStore } from '../store/store';
import { ago, useNow } from '../time';
import { parseClock } from '../timeparse';
import { nativeDriver, page, radius, type as t, useTheme } from '../theme';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = (n: number) => String(n).padStart(2, '0');

function lastRan(ms: number, now: number): string {
  const a = ago(ms, now);
  if (a === 'now') return 'Ran just now';
  if (/^\d/.test(a)) return `Last ran ${a} ago`;
  return `Last ran ${a === 'Yesterday' ? 'yesterday' : a}`;
}

function AutomationRow({ a, now, onEdit }: { a: Automation; now: number; onEdit: () => void }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const pend = usePending();
  const online = useOnline();
  const running = !!pend[`run:${a.id}`];
  const title = automationTitle(a.title) || describeAction(a, s.computers);
  const named = title === a.title; // a name he gave it: the action gets its own line too
  const del = async () => {
    const ok = await confirm(`Delete “${title}”?`, `${describeWhen(a)}. It won't run again.`, 'Delete');
    if (ok) deleteAutomation(a);
  };
  const actions: RowAction[] = [
    { key: 'run', label: 'Run now', icon: 'play', onPress: () => runAutomation(a) },
    { key: 'edit', label: 'Edit', icon: 'edit', onPress: onEdit },
    { key: 'delete', label: 'Delete', icon: 'trash', destructive: true, onPress: del },
  ];
  const last = a.lastRun ? lastRan(a.lastRun, now) : '';
  return (
    <SwipeRow actions={actions} swipe={[actions[0], actions[2]]} title={title} onPress={onEdit} label={`${title}, ${a.enabled ? 'on' : 'off'}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 12, paddingVertical: 11 }}>
        <Icon name={a.kind === 'schedule' ? 'clock' : 'bolt'} size={19} color={a.enabled ? c.ink2 : c.ink3} />
        <View style={{ flex: 1 }}>
          <Text style={[t.body, { color: a.enabled ? c.ink : c.ink3 }]} numberOfLines={1}>
            {title}
          </Text>
          <Text style={[t.small, { color: c.ink2, marginTop: 1 }]} numberOfLines={2}>
            {describeWhen(a)}
          </Text>
          {a.title && named ? (
            <Text style={[t.small, { color: c.ink3 }]} numberOfLines={1}>
              {describeAction(a, s.computers)}
            </Text>
          ) : null}
          {last ? <Text style={[t.tiny, { color: c.ink3, marginTop: 2 }]}>{last}</Text> : null}
        </View>
        {running ? <Spinner color={c.ink2} /> : null}
        <Toggle value={a.enabled} onChange={(v) => toggleAutomation(a, v)} disabled={!online} label={`${title}: ${a.enabled ? 'on' : 'off'}`} />
      </View>
    </SwipeRow>
  );
}

// ---------------- the editor ----------------

type Kind = 'schedule' | 'trigger';
type On = 'print_finished' | 'print_error' | 'whatsapp';
type Act = 'say' | 'ask' | 'routine' | 'open';

function Editor({ a, onClose }: { a: Automation | null; onClose: () => void }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const online = useOnline();
  const comps = s.computers;
  const [kind, setKind] = useState<Kind>(a?.kind ?? 'schedule');
  const [title, setTitle] = useState(a?.title ?? '');
  const [days, setDays] = useState<number[]>(a?.when?.days?.length ? a.when.days : [1, 2, 3, 4, 5]);
  const [time, setTime] = useState(a?.when?.time ?? (Platform.OS === 'web' ? '09:30' : ''));
  const [on, setOn] = useState<On>((a?.on as On) ?? 'print_finished');
  const [match, setMatch] = useState(a?.match ?? '');
  const [act, setAct] = useState<Act>(a?.action.type ?? 'say');
  const [what, setWhat] = useState(
    a ? (a.action.type === 'routine' ? a.action.name : a.action.type === 'open' ? a.action.target : a.action.text) : '',
  );
  const [computer, setComputer] = useState<string>(
    (a && 'computer' in a.action ? a.action.computer : undefined) ?? comps[0]?.name ?? '',
  );

  const clockOk = parseClock(time);
  const hhmm = clockOk ? `${pad(clockOk[0])}:${pad(clockOk[1])}` : '';
  const needsComputer = act === 'routine' || act === 'open';
  const valid = !!what.trim() && (kind === 'trigger' || (days.length > 0 && !!hhmm));

  const save = () => {
    if (!valid) return;
    const { last_run: _lr, ...raw } = (a?.raw ?? {}) as Record<string, unknown> & { last_run?: unknown };
    const action =
      act === 'routine'
        ? { type: 'routine', name: what.trim(), ...(computer ? { computer } : {}) }
        : act === 'open'
          ? { type: 'open', target: what.trim(), ...(computer ? { computer } : {}) }
          : { type: act, text: what.trim() };
    const item: Record<string, unknown> = {
      ...raw,
      ...(a ? { id: a.id } : {}),
      kind,
      title: title.trim(),
      enabled: a?.enabled ?? true,
      action,
    };
    if (kind === 'schedule') {
      item.when = { days: [...days].sort(), time: hhmm };
      delete item.on;
      delete item.match;
    } else {
      item.on = on;
      if (match.trim()) item.match = match.trim();
      else delete item.match;
      delete item.when;
    }
    if (saveAutomation(item)) onClose();
  };

  const del = async () => {
    if (!a) return;
    const ok = await confirm(`Delete “${a.title || 'this automation'}”?`, "It won't run again.", 'Delete');
    if (ok && deleteAutomation(a)) onClose();
  };

  const toggleDay = (d: number) => setDays((l) => (l.includes(d) ? l.filter((x) => x !== d) : [...l, d]));
  const same = (l: number[]) => l.length === days.length && l.every((d) => days.includes(d));

  const whatLabel =
    act === 'say' ? 'Notch says' : act === 'ask' ? 'Ask Notch' : act === 'routine' ? 'Routine' : 'App, website or file';
  const whatHint =
    act === 'say'
      ? 'Time to wrap up for the day.'
      : act === 'ask'
        ? 'What’s on my calendar tomorrow?'
        : act === 'routine'
          ? 'Start work'
          : 'Bambu Studio';

  return (
    <>
      {!a ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
          <Choice label="On a schedule" selected={kind === 'schedule'} onPress={() => setKind('schedule')} />
          <Choice label="When something happens" selected={kind === 'trigger'} onPress={() => setKind('trigger')} />
        </View>
      ) : null}

      <FieldLabel>Name</FieldLabel>
      <Field value={title} onChangeText={setTitle} placeholder={kind === 'schedule' ? 'Start work' : 'Print finished'} accessibilityLabel="Name" />

      {kind === 'schedule' ? (
        <>
          <FieldLabel>Days</FieldLabel>
          <View style={{ flexDirection: 'row', gap: 5 }}>
            {DAYS.map((d, i) => {
              const on = days.includes(i + 1);
              return (
                <Pressable
                  key={d}
                  accessibilityRole="button"
                  accessibilityLabel={d}
                  accessibilityState={{ selected: on }}
                  onPress={() => toggleDay(i + 1)}
                  style={({ pressed }) => ({
                    flex: 1,
                    height: 36,
                    borderRadius: radius.pill,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: on ? c.ink : c.surface2,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text style={[t.small, { fontSize: 13, color: on ? c.onInk : c.ink2, fontWeight: on ? '600' : '400' }]}>{d}</Text>
                </Pressable>
              );
            })}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            <Choice label="Every day" selected={same([1, 2, 3, 4, 5, 6, 7])} onPress={() => setDays([1, 2, 3, 4, 5, 6, 7])} />
            <Choice label="Weekdays" selected={same([1, 2, 3, 4, 5])} onPress={() => setDays([1, 2, 3, 4, 5])} />
            <Choice label="Weekends" selected={same([6, 7])} onPress={() => setDays([6, 7])} />
          </View>
          <FieldLabel>Time</FieldLabel>
          <TimeField mode="time" value={time} onChange={setTime} placeholder="09:30" />
          {time.trim() && !clockOk ? (
            <Text style={[t.small, { color: c.danger, marginTop: 6, marginLeft: 2 }]}>Try 09:30 or 6pm.</Text>
          ) : clockOk ? (
            <Text style={[t.small, { color: c.ink3, marginTop: 6, marginLeft: 2 }]}>{`At ${clockText(hhmm)}`}</Text>
          ) : null}
        </>
      ) : (
        <>
          <FieldLabel>When</FieldLabel>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Choice label="A print finishes" selected={on === 'print_finished'} onPress={() => setOn('print_finished')} />
            <Choice label="A printer has a problem" selected={on === 'print_error'} onPress={() => setOn('print_error')} />
            <Choice label="A WhatsApp message" selected={on === 'whatsapp'} onPress={() => setOn('whatsapp')} />
          </View>
          <FieldLabel>{on === 'whatsapp' ? 'From (optional)' : 'Printer (optional)'}</FieldLabel>
          <Field
            value={match}
            onChangeText={setMatch}
            placeholder={on === 'whatsapp' ? 'Anyone' : 'Any printer'}
            accessibilityLabel={on === 'whatsapp' ? 'From' : 'Printer'}
          />
        </>
      )}

      <FieldLabel>Then</FieldLabel>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Choice label="Say something" selected={act === 'say'} onPress={() => setAct('say')} />
        <Choice label="Ask Notch" selected={act === 'ask'} onPress={() => setAct('ask')} />
        <Choice label="Run a routine" selected={act === 'routine'} onPress={() => setAct('routine')} />
        <Choice label="Open" selected={act === 'open'} onPress={() => setAct('open')} />
      </View>
      <FieldLabel>{whatLabel}</FieldLabel>
      <Field value={what} onChangeText={setWhat} placeholder={whatHint} accessibilityLabel={whatLabel} />
      {needsComputer ? (
        comps.length > 1 ? (
          <>
            <FieldLabel>On</FieldLabel>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {comps.map((m) => (
                <Choice key={m.name} label={m.label || m.name} selected={computer === m.name} onPress={() => setComputer(m.name)} />
              ))}
            </View>
          </>
        ) : (
          <Text style={[t.small, { color: c.ink3, marginTop: 8, marginLeft: 2 }]}>
            {comps.length ? `On ${computerLabel(comps[0].name, comps)}` : 'On whichever computer is connected.'}
          </Text>
        )
      ) : null}

      <PrimaryButton label={a ? 'Save' : 'Add automation'} onPress={save} disabled={!valid || !online} style={{ marginTop: 22, height: 48 }} />
      {!online ? <Text style={[t.small, { color: c.ink3, marginTop: 8, textAlign: 'center' }]}>{OFFLINE_NOTE}</Text> : null}
      {a ? (
        <View style={{ alignItems: 'center', marginTop: 12 }}>
          <TextButton label="Delete automation" color={c.danger} onPress={del} />
        </View>
      ) : null}
    </>
  );
}

// ---------------- the screen ----------------

export function AutomationsScreen({ active, onBack }: { active: boolean; onBack: () => void }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useStore(connection.store);
  const now = useNow(60_000, active);
  const connected = s.state === 'connected';
  const [editing, setEditing] = useState<{ a: Automation | null; n: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const enter = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(enter, { toValue: 1, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
  }, [enter]);
  useEffect(() => {
    if (active && connected) connection.requestAutomations();
  }, [active, connected]);

  const open = (a: Automation | null) => {
    setEditing((e) => ({ a, n: (e?.n ?? 0) + 1 }));
    setSheet(true);
  };

  const list = s.automations ?? [];
  const schedules = list.filter((a) => a.kind === 'schedule');
  const triggers = list.filter((a) => a.kind === 'trigger');

  let body;
  if (s.unsupported.includes('automations')) {
    body = (
      <Text style={[t.body, { color: c.ink2, textAlign: 'center', paddingHorizontal: 32, paddingTop: 60 }]}>
        Automations will show up here once the Notch server is updated.
      </Text>
    );
  } else if (s.automations === null) {
    body = (
      <View style={{ paddingTop: 60, alignItems: 'center' }}>
        {connected ? <ActivityIndicator color={c.ink3} /> : <Text style={[t.body, { color: c.ink3 }]}>Not connected</Text>}
      </View>
    );
  } else if (!list.length) {
    body = (
      <View style={{ paddingHorizontal: 32, paddingTop: 56, alignItems: 'center', gap: 14 }}>
        <Text style={[t.body, { color: c.ink2, textAlign: 'center' }]}>
          Nothing set up yet. Make one here, or just tell Notch: “every weekday at 9:30, start work”.
        </Text>
        <TextButton label="New automation" bold onPress={() => open(null)} />
      </View>
    );
  } else {
    body = (
      <>
        {schedules.length ? (
          <Section label="Schedules">
            {schedules.map((a) => (
              <AutomationRow key={a.id} a={a} now={now} onEdit={() => open(a)} />
            ))}
          </Section>
        ) : null}
        {triggers.length ? (
          <Section label="Triggers">
            {triggers.map((a) => (
              <AutomationRow key={a.id} a={a} now={now} onEdit={() => open(a)} />
            ))}
          </Section>
        ) : null}
        <Text style={[t.small, { color: c.ink3, marginHorizontal: 32, marginTop: 14 }]}>
          These run on Notch, even when this {Platform.OS === 'web' ? 'browser' : 'phone'} is closed. Notch can make them by
          voice too: “every weekday at 9:30, start work” or “when a print finishes, tell me”.
        </Text>
      </>
    );
  }

  return (
    <Animated.View
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: c.bg,
        opacity: enter,
        transform: [{ translateX: enter.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
      }}
    >
      <View style={{ paddingTop: insets.top }}>
        <View style={[page, { height: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }]}>
          <IconButton name="chevronLeft" label="Back to settings" onPress={onBack} size={24} color={c.ink} />
          <Text accessibilityRole="header" style={[t.title, { color: c.ink, fontSize: 16, flex: 1, textAlign: 'center' }]}>
            Automations
          </Text>
          <IconButton name="plus" label="New automation" onPress={() => open(null)} size={22} color={s.unsupported.includes('automations') ? c.ink3 : c.ink} />
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <View style={page}>{body}</View>
      </ScrollView>
      <Sheet visible={sheet && !!editing} onClose={() => setSheet(false)} title={editing?.a ? 'Edit automation' : 'New automation'}>
        {editing ? <Editor key={editing.n} a={editing.a} onClose={() => setSheet(false)} /> : null}
      </Sheet>
    </Animated.View>
  );
}

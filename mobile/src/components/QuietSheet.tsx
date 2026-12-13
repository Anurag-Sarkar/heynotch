// Quiet hours: Notch says nothing out loud for a while, except timers, reminders and print-farm errors.
// Alerts still come in. For an hour, until tomorrow morning, until a time you type, or off.
import { useEffect, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { connection, useOnline } from '../connection';
import { OFFLINE_NOTE } from './SwipeRow';
import { setQuiet } from '../controls';
import { useStore } from '../store/store';
import { clock, startOfDay, when } from '../time';
import { DAY, HOUR, nextMorning, parseWhen, toLocalInput } from '../timeparse';
import { type as t, useTheme } from '../theme';
import { SmallButton } from './Controls';
import { Hairline } from './Card';
import { Icon, type IconName } from './Icon';
import { Sheet } from './Sheet';
import { TimeField } from './TimeField';

/** "Quiet until 9:00 AM", "Quiet until tomorrow 9:00 AM" */
export function quietText(until: number, now = Date.now()): string {
  if (until < startOfDay(now) + DAY) return `Quiet until ${clock(until)}`;
  return `Quiet until ${when(until, now).replace(/^Tomorrow/, 'tomorrow')}`;
}

function Option({ icon, label, sub, onPress, danger }: { icon: IconName; label: string; sub?: string; onPress: () => void; danger?: boolean }) {
  const { c } = useTheme();
  const online = useOnline();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sub ? `${label}, ${sub}` : label}
      accessibilityState={{ disabled: !online }}
      disabled={!online}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        minHeight: 56,
        paddingHorizontal: 4,
        opacity: !online ? 0.4 : pressed ? 0.6 : 1,
      })}
    >
      <Icon name={icon} size={19} color={danger ? c.danger : c.ink2} />
      <View style={{ flex: 1 }}>
        <Text style={[t.body, { color: danger ? c.danger : c.ink }]}>{label}</Text>
        {sub ? <Text style={[t.small, { color: c.ink3 }]}>{sub}</Text> : null}
      </View>
    </Pressable>
  );
}

export function QuietSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const online = useOnline();
  const [now, setNow] = useState(Date.now());
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!visible) return;
    const n = Date.now();
    setNow(n);
    setTyping(false);
    setTyped(Platform.OS === 'web' ? toLocalInput(nextMorning(n)) : '');
  }, [visible]);

  const on = s.quietUntil > now;
  const hour = now + HOUR;
  const morning = nextMorning(now);
  const custom = parseWhen(typed, now);
  const customOk = custom !== null && custom > now;

  const set = (ms: number) => {
    if (setQuiet(ms)) onClose();
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={on ? quietText(s.quietUntil, now) : 'Quiet'}>
      <Text style={[t.small, { color: c.ink2, marginBottom: 6 }]}>
        Notch stays silent except for timers, reminders and print-farm problems. Alerts still show up here.
      </Text>
      {!online ? <Text style={[t.small, { color: c.ink3, marginBottom: 6 }]}>{OFFLINE_NOTE}</Text> : null}
      <Option icon="clock" label="For 1 hour" sub={`Until ${clock(hour)}`} onPress={() => set(hour)} />
      <Hairline inset={37} />
      <Option
        icon="moon"
        label={new Date(now).getHours() < 5 ? 'Until this morning' : 'Until tomorrow morning'}
        sub={`Until ${when(morning, now).replace(/^Tomorrow/, 'tomorrow')}`}
        onPress={() => set(morning)}
      />
      <Hairline inset={37} />
      <Option icon="edit" label="Until a time…" onPress={() => setTyping((v) => !v)} />
      {typing ? (
        <View style={{ paddingLeft: 37, paddingBottom: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <TimeField mode="datetime" value={typed} onChange={setTyped} onSubmit={() => customOk && set(custom!)} label="Quiet until" />
            </View>
            <SmallButton label="Set" kind="primary" disabled={!customOk || !online} onPress={() => customOk && set(custom!)} />
          </View>
          <Text style={[t.small, { color: typed.trim() && !customOk ? c.danger : c.ink3, marginTop: 8 }]}>
            {customOk ? quietText(custom!, now) : typed.trim() ? 'Try 18:30, 7am or tomorrow 9.' : 'A time, like 18:30 or 7am.'}
          </Text>
        </View>
      ) : null}
      {on ? (
        <>
          <Hairline inset={37} />
          <Option icon="power" label="Turn off quiet" onPress={() => set(0)} />
        </>
      ) : null}
    </Sheet>
  );
}

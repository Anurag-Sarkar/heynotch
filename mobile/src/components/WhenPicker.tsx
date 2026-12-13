// Choosing a time: a few presets as pills, or type one (the web gets the browser's picker), with a quiet line
// saying when that is ("Tomorrow 9:00 AM"). Used for reminders, quiet hours and snoozing.
import { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { parseWhen, toLocalInput } from '../timeparse';
import { when } from '../time';
import { type as t, useTheme } from '../theme';
import { Choice } from './Controls';
import { TimeField } from './TimeField';

export type Preset = { label: string; ms: number };

export function WhenPicker({
  value,
  onChange,
  presets,
  initial,
  prefix = '',
  typedLabel = 'Or type a time',
  onSubmit,
}: {
  value: number | null;
  onChange: (ms: number | null) => void;
  presets: Preset[];
  /** the web picker starts here */
  initial?: number;
  prefix?: string;
  typedLabel?: string;
  onSubmit?: () => void;
}) {
  const { c } = useTheme();
  const web = Platform.OS === 'web';
  const [typed, setTyped] = useState(() => (web && initial ? toLocalInput(initial) : ''));
  const [usingTyped, setUsingTyped] = useState(false);

  const onType = (s: string) => {
    setTyped(s);
    setUsingTyped(true);
    onChange(parseWhen(s));
  };
  const pick = (p: Preset) => {
    setUsingTyped(false);
    if (web) setTyped(toLocalInput(p.ms));
    else setTyped('');
    onChange(p.ms);
  };

  const bad = usingTyped && !!typed.trim() && value === null;
  const past = value !== null && value <= Date.now();

  return (
    <View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {presets.map((p) => (
          <Choice key={p.label} label={p.label} selected={!usingTyped && value === p.ms} onPress={() => pick(p)} />
        ))}
      </View>
      <Text style={[t.tiny, { color: c.ink3, marginTop: 16, marginBottom: 7, marginLeft: 2 }]}>{typedLabel}</Text>
      <TimeField mode="datetime" value={typed} onChange={onType} onSubmit={onSubmit} />
      <Text
        accessibilityLiveRegion="polite"
        style={[t.small, { color: bad || past ? c.danger : c.ink2, marginTop: 10, marginLeft: 2, minHeight: 18 }]}
      >
        {bad
          ? 'Try 18:30, 9am, tomorrow 9 or 2026-12-14 09:00.'
          : past
            ? 'That time has already passed.'
            : value !== null
              ? prefix
                ? `${prefix} ${when(value).replace(/^Tomorrow/, 'tomorrow')}`
                : when(value)
              : ''}
      </Text>
    </View>
  );
}

// Buttons, chips, the status dot and a pressable icon. Quiet by default; the primary button is ink on bg.
import type { ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, type StyleProp, Switch, Text, View, type ViewStyle } from 'react-native';
import { radius, type as t, useTheme } from '../theme';
import { Icon, type IconName } from './Icon';

type ButtonProps = {
  label: string;
  onPress: () => void;
  icon?: IconName;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function PrimaryButton({ label, onPress, icon, busy, disabled, style }: ButtonProps) {
  const { c } = useTheme();
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={off}
      style={({ pressed }) => [
        {
          height: 52,
          borderRadius: radius.control + 4,
          backgroundColor: c.ink,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 8,
          opacity: off ? 0.5 : pressed ? 0.85 : 1,
        },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={c.onInk} /> : icon ? <Icon name={icon} size={18} color={c.onInk} /> : null}
      <Text style={[t.body, { color: c.onInk, fontWeight: '600' }]}>{label}</Text>
    </Pressable>
  );
}

export function SecondaryButton({ label, onPress, icon, disabled, style }: ButtonProps) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        {
          height: 52,
          borderRadius: radius.control + 4,
          backgroundColor: pressed ? c.surface2 : 'transparent',
          borderWidth: 1,
          borderColor: c.line,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 8,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
    >
      {icon ? <Icon name={icon} size={18} color={c.ink} /> : null}
      <Text style={[t.body, { color: c.ink, fontWeight: '500' }]}>{label}</Text>
    </Pressable>
  );
}

export function TextButton({
  label,
  onPress,
  color,
  bold,
}: {
  label: string;
  onPress: () => void;
  color?: string;
  bold?: boolean;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1, paddingVertical: 4 })}
    >
      <Text style={[t.body, { color: color ?? c.ink, fontWeight: bold ? '600' : '400' }]}>{label}</Text>
    </Pressable>
  );
}

export function Chip({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => ({
        paddingHorizontal: 14,
        paddingVertical: 9,
        borderRadius: radius.pill,
        backgroundColor: c.surface2,
        opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      <Text style={[t.small, { fontSize: 14, color: c.ink2 }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({
  name,
  label,
  onPress,
  color,
  size = 20,
}: {
  name: IconName;
  label: string;
  onPress: () => void;
  color?: string;
  size?: number;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: pressed ? c.surface2 : 'transparent',
      })}
    >
      <Icon name={name} size={size} color={color ?? c.ink2} />
    </Pressable>
  );
}

export function Dot({ color, size = 6 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

export function Centered({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ alignItems: 'center', justifyContent: 'center' }, style]}>{children}</View>;
}

/** On/off switch in the app's colours. */
export function Toggle({
  value,
  onChange,
  disabled,
  label,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  const { c } = useTheme();
  const sw = (
    <Switch
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      accessibilityLabel={label}
      trackColor={{ false: c.line, true: c.ok }}
      thumbColor={Platform.OS === 'web' ? '#FFFFFF' : undefined}
      {...(Platform.OS === 'web' ? ({ activeThumbColor: '#FFFFFF' } as object) : {})}
    />
  );
  if (Platform.OS !== 'web') return sw;
  // Web: dimmed when disabled (iOS does that by itself). Rows ignore clicks that land on it (SwipeRow).
  return (
    <View style={{ opacity: disabled ? 0.4 : 1 }}>
      {sw}
    </View>
  );
}

/** A compact inline button for rows and cards: "Allow", "Reply", "Retry". */
export function SmallButton({
  label,
  onPress,
  icon,
  kind = 'quiet',
  disabled,
  busy,
}: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  kind?: 'primary' | 'quiet' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  const { c } = useTheme();
  const primary = kind === 'primary';
  const fg = primary ? c.onInk : kind === 'danger' ? c.danger : c.ink;
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      onPress={onPress}
      disabled={off}
      hitSlop={4}
      style={({ pressed }) => ({
        height: 32,
        paddingHorizontal: 13,
        borderRadius: radius.control,
        backgroundColor: primary ? c.ink : c.surface2,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        opacity: off ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator size="small" color={fg} />
      ) : icon ? (
        <Icon name={icon} size={15} color={fg} strokeWidth={1.8} />
      ) : null}
      <Text style={[t.small, { fontSize: 14, color: fg, fontWeight: primary ? '600' : '500' }]}>{label}</Text>
    </Pressable>
  );
}

/** A choice pill that can be selected ("+10 min", "Weekdays", "Print error"). */
export function Choice({
  label,
  selected,
  onPress,
  disabled,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => ({
        paddingHorizontal: 13,
        height: 34,
        justifyContent: 'center',
        borderRadius: radius.pill,
        backgroundColor: selected ? c.ink : c.surface2,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <Text style={[t.small, { fontSize: 14, color: selected ? c.onInk : c.ink2, fontWeight: selected ? '600' : '400' }]}>
        {label}
      </Text>
    </Pressable>
  );
}

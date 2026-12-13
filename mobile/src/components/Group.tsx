// iOS-style inset grouped lists for Settings and Activity & devices.
import { Children, Fragment, type ReactNode, isValidElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { radius, type as t, useTheme } from '../theme';
import { Icon } from './Icon';

export function Section({ label, footer, children }: { label?: string; footer?: string; children: ReactNode }) {
  const { c } = useTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={{ marginTop: 24, paddingHorizontal: 16 }}>
      {label ? <Text style={[t.label, { color: c.ink3, marginLeft: 16, marginBottom: 8 }]}>{label}</Text> : null}
      <View
        style={{
          backgroundColor: c.surface,
          borderRadius: radius.card,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
          overflow: 'hidden',
        }}
      >
        {rows.map((row, i) => (
          <Fragment key={row.key ?? i}>
            {i > 0 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line, marginLeft: 16 }} /> : null}
            {row}
          </Fragment>
        ))}
      </View>
      {footer ? <Text style={[t.small, { color: c.ink3, marginHorizontal: 16, marginTop: 8 }]}>{footer}</Text> : null}
    </View>
  );
}

type RowProps = {
  label: string;
  value?: string;
  sub?: string;
  left?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  chevron?: boolean;
  danger?: boolean;
  center?: boolean;
  valueLines?: number;
};

export function Row({ label, value, sub, left, right, onPress, chevron, danger, center, valueLines = 1 }: RowProps) {
  const { c } = useTheme();
  const body = (pressed: boolean) => (
    <View
      style={{
        minHeight: 50,
        paddingHorizontal: 16,
        paddingVertical: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        backgroundColor: pressed ? c.surface2 : 'transparent',
      }}
    >
      {left}
      <View style={{ flex: center ? undefined : 1, flexGrow: 1, alignItems: center ? 'center' : 'flex-start' }}>
        <Text style={[t.body, { color: danger ? c.danger : c.ink }]} numberOfLines={1}>
          {label}
        </Text>
        {sub ? (
          <Text style={[t.small, { color: c.ink3, marginTop: 1 }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text
          style={[t.body, { color: c.ink2, flexShrink: 1, maxWidth: '62%', textAlign: 'right' }]}
          numberOfLines={valueLines}
          ellipsizeMode="middle"
        >
          {value}
        </Text>
      ) : null}
      {right}
      {chevron ? <Icon name="chevronRight" size={16} color={c.ink3} /> : null}
    </View>
  );
  if (!onPress) return body(false);
  return (
    <Pressable accessibilityRole="button" onPress={onPress}>
      {({ pressed }) => body(pressed)}
    </Pressable>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { c, scheme } = useTheme();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: c.surface2, borderRadius: radius.control, padding: 2, margin: 8 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={{
              flex: 1,
              height: 34,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.control - 2,
              backgroundColor: on ? (scheme === 'dark' ? c.line : c.surface) : 'transparent',
              shadowColor: '#000',
              shadowOpacity: on && scheme === 'light' ? 0.08 : 0,
              shadowRadius: 3,
              shadowOffset: { width: 0, height: 1 },
            }}
          >
            <Text style={[t.small, { fontSize: 14, color: on ? c.ink : c.ink2, fontWeight: on ? '600' : '400' }]}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

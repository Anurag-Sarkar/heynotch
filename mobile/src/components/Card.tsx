// Home's building blocks: a quiet card, a section label with optional extras, a hairline, and a text field.
import type { ReactNode } from 'react';
import { Platform, StyleSheet, Text, TextInput, type TextInputProps, View } from 'react-native';
import { radius, sans, type as t, useTheme } from '../theme';

export function Card({ children }: { children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        backgroundColor: c.surface,
        borderRadius: radius.card,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: c.line,
        overflow: 'hidden',
      }}
    >
      {children}
    </View>
  );
}

export function SectionHead({ label, extra, right }: { label: string; extra?: ReactNode; right?: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 22, marginBottom: 8, paddingHorizontal: 4 }}>
      <Text accessibilityRole="header" style={[t.label, { color: c.ink3 }]}>
        {label}
      </Text>
      {extra}
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

export function Hairline({ inset = 0 }: { inset?: number }) {
  const { c } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line, marginLeft: inset }} />;
}

/** A plain text field on surface2 (sheets and inline replies). */
export function Field({ style, multiline, ...rest }: TextInputProps) {
  const { c, scheme } = useTheme();
  return (
    <TextInput
      placeholderTextColor={c.ink3}
      keyboardAppearance={scheme}
      selectionColor={c.accent}
      multiline={multiline}
      {...rest}
      style={[
        t.body,
        {
          color: c.ink,
          backgroundColor: c.surface2,
          borderRadius: radius.control,
          paddingHorizontal: 12,
          paddingVertical: multiline ? 10 : 0,
          minHeight: multiline ? 84 : 44,
          height: multiline ? undefined : 44,
          fontFamily: sans,
          textAlignVertical: multiline ? 'top' : 'center',
        },
        Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
        style,
      ]}
    />
  );
}

/** A small label above a field in a sheet. */
export function FieldLabel({ children }: { children: string }) {
  const { c } = useTheme();
  return <Text style={[t.tiny, { color: c.ink3, marginTop: 18, marginBottom: 7, marginLeft: 2 }]}>{children}</Text>;
}

// Messages: yours in a surface2 bubble on the right; Notch's as plain text on the background (like Claude).
import { Text, View } from 'react-native';
import { radius, type as t, useTheme } from '../theme';
import { Icon } from './Icon';
import { sourceIcon, sourceLabel } from './Sources';
import { ThinkingDots } from './ThinkingDots';

export function UserBubble({
  text,
  voice,
  transcribing,
  source,
}: {
  text: string;
  voice?: boolean;
  transcribing?: boolean;
  source?: string; // where it was said or typed: a tiny icon beside the bubble
}) {
  const { c } = useTheme();
  const placeholder = voice && !text;
  const icon = sourceIcon(source);
  const bubble = (
    <View
      style={{
        alignSelf: 'flex-end',
        maxWidth: icon ? '100%' : '80%',
        flexShrink: 1,
        backgroundColor: c.surface2,
        borderRadius: radius.bubble,
        paddingHorizontal: 14,
        paddingVertical: 9,
        marginTop: icon ? 0 : 16,
        marginBottom: icon ? 0 : 4,
      }}
    >
      {placeholder ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 }}>
          <Icon name="mic" size={15} color={c.ink2} />
          {transcribing ? (
            <ThinkingDots inline />
          ) : (
            <Text style={[t.body, { color: c.ink2 }]}>Voice message</Text>
          )}
        </View>
      ) : (
        <Text selectable style={[t.body, { color: c.ink }]}>
          {text}
        </Text>
      )}
    </View>
  );
  if (!icon) return bubble;
  return (
    <View
      style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'flex-end', gap: 6, marginTop: 16, marginBottom: 4, maxWidth: '86%', alignSelf: 'flex-end' }}
      accessibilityLabel={sourceLabel(source)}
    >
      <View style={{ paddingBottom: 10 }}>
        <Icon name={icon} size={14} color={c.ink3} strokeWidth={1.8} />
      </View>
      {bubble}
    </View>
  );
}

export function NotchText({ text }: { text: string }) {
  const { c } = useTheme();
  return (
    <Text selectable style={[t.body, { color: c.ink, marginTop: 12, marginBottom: 4 }]}>
      {text}
    </Text>
  );
}

export function ErrorRow({ text }: { text: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 12 }}>
      <View style={{ paddingTop: 1 }}>
        <Icon name="cross" size={14} color={c.danger} strokeWidth={2} />
      </View>
      <Text style={[t.small, { color: c.danger, flex: 1 }]}>{text}</Text>
    </View>
  );
}

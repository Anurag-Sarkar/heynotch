// The bottom tab bar: Home · Chats · Settings. Line icons with small labels, a hairline on top, safe-area aware.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sans, useTheme } from '../theme';
import { Icon, type IconName } from './Icon';

export type TabKey = 'home' | 'chats' | 'settings';

const TABS: { key: TabKey; label: string; icon: IconName }[] = [
  { key: 'home', label: 'Home', icon: 'home' },
  { key: 'chats', label: 'Chats', icon: 'chats' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
];

export function TabBar({
  tab,
  onChange,
  dots,
}: {
  tab: TabKey;
  onChange: (t: TabKey) => void;
  dots?: Partial<Record<TabKey, boolean>>;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      accessibilityRole="tablist"
      style={{
        backgroundColor: c.bg,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: c.line,
        paddingBottom: insets.bottom > 0 ? insets.bottom - 4 : 6,
      }}
    >
      <View style={{ flexDirection: 'row', height: 54, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
        {TABS.map((it) => {
          const on = it.key === tab;
          const color = on ? c.ink : c.ink3;
          return (
            <Pressable
              key={it.key}
              accessibilityRole="tab"
              accessibilityLabel={it.label}
              accessibilityState={{ selected: on }}
              onPress={() => onChange(it.key)}
              style={({ pressed }) => ({
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 3,
                paddingTop: 4,
                opacity: pressed && !on ? 0.6 : 1,
              })}
            >
              <View>
                <Icon name={it.icon} size={23} color={color} strokeWidth={on ? 1.9 : 1.7} />
                {dots?.[it.key] ? (
                  <View
                    style={{
                      position: 'absolute',
                      top: -1,
                      right: -4,
                      width: 9,
                      height: 9,
                      borderRadius: 5,
                      backgroundColor: c.accent,
                      borderWidth: 2,
                      borderColor: c.bg,
                    }}
                  />
                ) : null}
              </View>
              <Text
                style={{
                  fontFamily: sans,
                  fontSize: 10.5,
                  lineHeight: 13,
                  letterSpacing: 0.1,
                  color,
                  fontWeight: on ? '600' : '500',
                }}
              >
                {it.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

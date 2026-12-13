// A quiet strip under the header while the line to Notch is down: "Reconnecting…" or "Couldn't reach Notch · Retry".
import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, Text, View } from 'react-native';
import { connection } from '../connection';
import { useStore } from '../store/store';
import { nativeDriver, page, type as t, useTheme } from '../theme';
import { Dot } from './Controls';

export function Banner() {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const show = s.state !== 'connected' && (s.failures > 0 || s.state === 'offline');
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(anim, {
      toValue: show ? 1 : 0,
      duration: 200,
      easing: Easing.out(Easing.quad),
      useNativeDriver: nativeDriver,
    }).start();
  }, [show, anim]);
  if (!show) return null;
  const text = s.state === 'connecting' ? 'Reconnecting to Notch…' : s.error || "Couldn't reach Notch.";
  return (
    <View style={page}>
      <Animated.View
        style={{
          opacity: anim,
          transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) }],
          marginHorizontal: 16,
          marginBottom: 4,
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderRadius: 10,
          backgroundColor: c.surface2,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Dot color={s.state === 'connecting' ? c.warn : c.danger} />
        <Text style={[t.small, { color: c.ink2, flex: 1 }]} numberOfLines={1}>
          {text}
        </Text>
        {s.state === 'offline' ? (
          <Pressable accessibilityRole="button" onPress={() => connection.reconnectNow()} hitSlop={10}>
            <Text style={[t.small, { color: c.ink, fontWeight: '600' }]}>Retry</Text>
          </Pressable>
        ) : null}
      </Animated.View>
    </View>
  );
}

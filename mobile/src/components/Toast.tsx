// The short line from store/notice.ts, floating just above the tab bar (or the composer). Tap to hide.
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, Text } from 'react-native';
import { type Notice, hideNotice, useNotice } from '../store/notice';
import { nativeDriver, radius, type as t, useTheme } from '../theme';
import { Dot } from './Controls';

export function Toast({ bottom }: { bottom: number }) {
  const { c } = useTheme();
  const n = useNotice();
  const [shown, setShown] = useState<Notice | null>(n);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (n) {
      setShown(n);
      Animated.timing(anim, { toValue: 1, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
    } else {
      Animated.timing(anim, { toValue: 0, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
      const tm = setTimeout(() => setShown(null), 220); // not tied to the animation: a paused one mustn't leave it up
      return () => clearTimeout(tm);
    }
  }, [n, anim]);

  if (!shown) return null;
  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        left: 16,
        right: 16,
        bottom,
        alignItems: 'center',
        opacity: anim,
        transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
      }}
    >
      <Pressable
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        onPress={hideNotice}
        style={{
          maxWidth: 480,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: radius.card,
          backgroundColor: c.ink,
        }}
      >
        {shown.tone === 'error' ? <Dot color={c.danger} size={7} /> : null}
        <Text style={[t.small, { color: c.onInk, flexShrink: 1 }]} numberOfLines={3}>
          {shown.text}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

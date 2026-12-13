// Three small ink3 dots pulsing while Notch works on an answer.
import { useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import { nativeDriver, useTheme } from '../theme';

export function ThinkingDots({ inline }: { inline?: boolean }) {
  const { c } = useTheme();
  const v = useRef([0, 1, 2].map(() => new Animated.Value(0.25))).current;

  useEffect(() => {
    const anims = v.map((val, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 160),
          Animated.timing(val, { toValue: 1, duration: 360, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }),
          Animated.timing(val, { toValue: 0.25, duration: 420, easing: Easing.in(Easing.quad), useNativeDriver: nativeDriver }),
          Animated.delay((2 - i) * 160),
        ]),
      ),
    );
    anims.forEach((a) => a.start());
    return () => anims.forEach((a) => a.stop());
  }, [v]);

  return (
    <View
      accessibilityLabel="Notch is thinking"
      style={{ flexDirection: 'row', gap: 5, paddingVertical: inline ? 0 : 10, marginTop: inline ? 0 : 8, alignItems: 'center' }}
    >
      {v.map((val, i) => (
        <Animated.View
          key={i}
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: c.ink3,
            opacity: val,
            transform: [{ scale: val.interpolate({ inputRange: [0.25, 1], outputRange: [0.85, 1.1] }) }],
          }}
        />
      ))}
    </View>
  );
}

// The Notch mark: a dark rounded screen with two pill eyes. Eyes blink now and then; closed (a thin line) when offline.
import { useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import { mark, nativeDriver, useTheme } from '../theme';

type Props = { size: number; awake?: boolean; blink?: boolean };

export function Mark({ size, awake = true, blink = true }: Props) {
  const { scheme, c } = useTheme();
  const w = size;
  const h = Math.round(size * 0.73);
  const eyeW = Math.max(2, w * 0.152);
  const eyeH = h * 0.47;
  const open = useRef(new Animated.Value(awake ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(open, {
      toValue: awake ? 1 : 0,
      duration: 220,
      easing: Easing.out(Easing.quad),
      useNativeDriver: nativeDriver,
    }).start();
  }, [awake, open]);

  useEffect(() => {
    if (!awake || !blink) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        Animated.sequence([
          Animated.timing(open, { toValue: 0.08, duration: 90, easing: Easing.in(Easing.quad), useNativeDriver: nativeDriver }),
          Animated.timing(open, { toValue: 1, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }),
        ]).start();
        schedule();
      }, 3500 + Math.random() * 4500);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [awake, blink, open]);

  const minScale = Math.max(1.4, h * 0.05) / eyeH;
  const scaleY = open.interpolate({ inputRange: [0, 1], outputRange: [minScale, 1] });

  const b = scheme === 'dark' ? 1 : 0; // hairline so the dark body still reads on the dark background
  const eye = (left: number) => (
    <Animated.View
      style={{
        position: 'absolute',
        left,
        top: (h - eyeH) / 2 - b,
        width: eyeW,
        height: eyeH,
        borderRadius: eyeW / 2,
        backgroundColor: mark.eyes,
        transform: [{ scaleY }],
      }}
    />
  );

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Notch"
      style={{
        width: w,
        height: h,
        borderRadius: w * 0.24,
        backgroundColor: mark.body,
        borderWidth: b,
        borderColor: c.line,
      }}
    >
      {eye(w * 0.2586 - b)}
      {eye(w * 0.5897 - b)}
    </View>
  );
}

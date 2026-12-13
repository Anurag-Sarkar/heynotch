// A pop-up from Notch (notify.ts) at the top of the screen: the app name small, then the title and the text.
// Slides in, goes by itself after a few seconds, swipe it up or sideways to dismiss, tap it to open Home (Alerts).
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Popup, clearPopups, dismissPopup, usePopup } from '../notify';
import { nativeDriver, radius, type as t, useTheme } from '../theme';

export function PopupBanner({ onOpen }: { onOpen: () => void }) {
  const { c, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const p = usePopup();
  const [shown, setShown] = useState<Popup | null>(p);
  const anim = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;

  useEffect(() => {
    if (p) {
      setShown(p);
      drag.setValue({ x: 0, y: 0 });
      anim.setValue(0);
      Animated.timing(anim, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: nativeDriver }).start();
      return;
    }
    Animated.timing(anim, { toValue: 0, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: nativeDriver }).start();
    const tm = setTimeout(() => setShown(null), 220); // not tied to the animation: a paused one mustn't leave it up
    return () => clearTimeout(tm);
  }, [p, anim, drag]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 6 || Math.abs(g.dx) > 6,
      onPanResponderMove: (_e, g) => drag.setValue({ x: g.dx, y: Math.min(0, g.dy) }),
      onPanResponderRelease: (_e, g) => {
        if (g.dy < -30 || Math.abs(g.dx) > 80) {
          dismissPopup();
        } else {
          Animated.spring(drag, { toValue: { x: 0, y: 0 }, useNativeDriver: nativeDriver }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(drag, { toValue: { x: 0, y: 0 }, useNativeDriver: nativeDriver }).start();
      },
    }),
  ).current;

  if (!shown) return null;
  const head = shown.computer ? `${shown.app} · ${shown.computer}` : shown.app;
  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        top: insets.top + 8,
        left: 12,
        right: 12,
        alignItems: 'center',
        opacity: anim,
        transform: [
          { translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-80, 0] }) },
          { translateX: drag.x },
          { translateY: drag.y },
        ],
      }}
    >
      <View {...pan.panHandlers} style={{ width: '100%', maxWidth: 480 }}>
        <Pressable
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          accessibilityHint="Opens Alerts on Home"
          onPress={() => {
            clearPopups();
            onOpen();
          }}
          style={({ pressed }) => ({
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: radius.card,
            backgroundColor: pressed ? c.surface2 : c.surface,
            borderWidth: 1,
            borderColor: c.line,
            shadowColor: '#000',
            shadowOpacity: scheme === 'dark' ? 0.4 : 0.12,
            shadowRadius: 14,
            shadowOffset: { width: 0, height: 4 },
            elevation: 6,
          })}
        >
          <Text style={[t.tiny, { color: c.ink3 }]} numberOfLines={1}>
            {head}
          </Text>
          {shown.title ? (
            <Text style={[t.small, { color: c.ink, fontWeight: '600', marginTop: 1 }]} numberOfLines={1}>
              {shown.title}
            </Text>
          ) : null}
          {shown.text ? (
            <Text style={[t.small, { color: c.ink2 }]} numberOfLines={2}>
              {shown.text}
            </Text>
          ) : null}
        </Pressable>
      </View>
    </Animated.View>
  );
}

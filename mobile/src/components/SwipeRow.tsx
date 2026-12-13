// A row with actions that stay out of the way. Phone: swipe left to reveal one or two buttons, or long-press for
// the full list in a small sheet. Web: a quiet ⋯ button at the end of the row (shown on hover; always there on
// touch screens), long-press works too. VoiceOver gets the same actions as custom actions.
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Platform, Pressable, Text, View } from 'react-native';
import { useOnline } from '../connection';
import { openActions } from '../store/sheet';
import { nativeDriver, type as t, useTheme } from '../theme';
import * as haptics from '../native/haptics';
import { Icon, type IconName } from './Icon';

export type RowAction = {
  key: string;
  label: string;
  icon?: IconName;
  destructive?: boolean;
  /** works without Notch (everything else is greyed out while offline) */
  local?: boolean;
  onPress: () => void;
};

export const OFFLINE_NOTE = 'Needs a connection to Notch.';

const BTN = 80;
const isWeb = Platform.OS === 'web';
const touchWeb =
  isWeb && typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;

let closeOpenRow: (() => void) | null = null; // one row open at a time

/** Web: a click on a switch, text field or button inside the row is that control's, not the row's. */
function fromControl(e: unknown): boolean {
  if (!isWeb) return false;
  const target = (e as { nativeEvent?: { target?: { closest?: (s: string) => unknown } } })?.nativeEvent?.target;
  return !!target?.closest?.('input, textarea, [role="switch"], [role="button"] [role="button"]');
}

export function SwipeRow({
  actions,
  swipe,
  title,
  onPress,
  children,
  bg,
  label,
}: {
  actions: RowAction[];
  /** revealed by swiping left on the phone (default: the last two actions) */
  swipe?: RowAction[];
  /** shown at the top of the long-press sheet */
  title?: string;
  onPress?: () => void;
  children: ReactNode;
  /** the row's own background, which covers the swipe buttons */
  bg?: string;
  /** accessibility label for the row */
  label?: string;
}) {
  const { c } = useTheme();
  const shown = (swipe ?? actions.slice(-2)).slice(0, 3);
  const width = shown.length * BTN;
  const x = useRef(new Animated.Value(0)).current;
  const isOpen = useRef(false);
  const base = useRef(0);
  const [revealed, setRevealed] = useState(false);
  const [hover, setHover] = useState(false);
  const online = useOnline();
  const can = (a: RowAction) => online || !!a.local;

  const animate = (to: number, done?: () => void) =>
    Animated.timing(x, { toValue: to, duration: 190, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start(done);

  const close = () => {
    isOpen.current = false;
    if (closeOpenRow === close) closeOpenRow = null;
    animate(0, () => setRevealed(false));
  };
  const openRow = () => {
    if (closeOpenRow && closeOpenRow !== close) closeOpenRow();
    closeOpenRow = close;
    isOpen.current = true;
    animate(-width);
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) =>
          !isWeb && width > 0 && Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
        onPanResponderGrant: () => {
          x.stopAnimation();
          base.current = isOpen.current ? -width : 0;
          setRevealed(true);
        },
        onPanResponderMove: (_e, g) => {
          let v = base.current + g.dx;
          if (v > 0) v = v / 4;
          if (v < -width) v = -width + (v + width) / 3;
          x.setValue(v);
        },
        onPanResponderRelease: (_e, g) => {
          const v = base.current + g.dx;
          if (v < -width / 2 || g.vx < -0.4) openRow();
          else close();
        },
        onPanResponderTerminate: () => close(),
        onPanResponderTerminationRequest: () => false,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [width],
  );

  const menu = () => {
    if (!actions.length) return;
    haptics.select();
    if (isOpen.current) close();
    openActions({
      title,
      message: actions.some((a) => !can(a)) ? OFFLINE_NOTE : undefined,
      actions: actions.map((a) => ({ label: a.label, icon: a.icon, destructive: a.destructive, disabled: !can(a), onPress: a.onPress })),
    });
  };

  const run = (a: RowAction) => {
    if (!can(a)) return;
    close();
    a.onPress();
  };

  const surface = bg ?? c.surface;

  return (
    <View style={{ overflow: 'hidden' }}>
      {revealed && shown.length ? (
        <View style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width, flexDirection: 'row' }}>
          {shown.map((a) => (
            <Pressable
              key={a.key}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              accessibilityState={{ disabled: !can(a) }}
              disabled={!can(a)}
              onPress={() => run(a)}
              style={({ pressed }) => ({
                width: BTN,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                backgroundColor: a.destructive ? c.danger : c.surface2,
                opacity: !can(a) ? 0.4 : pressed ? 0.8 : 1,
              })}
            >
              {a.icon ? <Icon name={a.icon} size={18} color={a.destructive ? '#FFFFFF' : c.ink} /> : null}
              <Text style={[t.tiny, { color: a.destructive ? '#FFFFFF' : c.ink, fontWeight: '600' }]} numberOfLines={1}>
                {a.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }], backgroundColor: surface }}>
        <Pressable
          accessibilityRole={onPress ? 'button' : undefined}
          accessibilityLabel={label}
          accessibilityActions={actions.map((a) => ({ name: a.key, label: a.label }))}
          onAccessibilityAction={(e) => {
            const a = actions.find((x) => x.key === e.nativeEvent.actionName);
            if (a && can(a)) a.onPress();
          }}
          onPress={(e) => {
            if (fromControl(e)) return;
            if (isOpen.current) close();
            else onPress?.();
          }}
          onLongPress={actions.length ? menu : undefined}
          delayLongPress={380}
          onHoverIn={isWeb ? () => setHover(true) : undefined}
          onHoverOut={isWeb ? () => setHover(false) : undefined}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: pressed && onPress ? c.surface2 : 'transparent',
          })}
        >
          <View style={{ flex: 1 }}>{children}</View>
          {isWeb && actions.length ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title ? `More for ${title}` : 'More'}
              onPress={menu}
              hitSlop={6}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
                width: 30,
                height: 30,
                marginRight: 8,
                borderRadius: 15,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: hover || touchWeb ? 1 : 0,
                backgroundColor: pressed || hovered ? c.surface2 : 'transparent',
              })}
            >
              <Icon name="more" size={17} color={c.ink3} />
            </Pressable>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}

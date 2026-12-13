// Bottom sheets: a `Sheet` for small forms (edit a reminder, quiet hours, the robot) and the one action sheet host
// (long-press a row, or its ⋯ button on the web). Slides up 8 px and fades, 200 ms; tap outside to close.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type ActionSheetSpec, closeActions, useActionSheet } from '../store/sheet';
import { nativeDriver, radius, type as t, useTheme } from '../theme';
import { IconButton } from './Controls';
import { Icon } from './Icon';

function BottomModal({
  visible,
  onClose,
  children,
  onClosed,
}: {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  onClosed?: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const anim = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  const shown = useRef(visible);
  shown.current = visible;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      Animated.timing(anim, { toValue: 1, duration: 210, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
      return;
    }
    if (!mounted) return;
    // Unmount when the fade ends, or after a moment anyway: a paused animation (a background browser tab) must
    // never leave an invisible sheet covering the screen.
    let done = false;
    const finish = () => {
      if (done || shown.current) return;
      done = true;
      setMounted(false);
      onClosed?.();
    };
    Animated.timing(anim, { toValue: 0, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start(finish);
    const tm = setTimeout(finish, 320);
    return () => clearTimeout(tm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!mounted) return null;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim, opacity: anim }]}>
          <Pressable accessibilityLabel="Close" style={{ flex: 1 }} onPress={onClose} />
        </Animated.View>
        <View style={{ flex: 1 }} pointerEvents="box-none" />
        <Animated.View
          style={{
            width: '100%',
            maxWidth: 560,
            alignSelf: 'center',
            maxHeight: '88%',
            opacity: anim,
            transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
            paddingBottom: Math.max(insets.bottom, 10),
            paddingHorizontal: 8,
          }}
        >
          {children}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Sheet({
  visible,
  onClose,
  title,
  children,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <BottomModal visible={visible} onClose={onClose}>
      <View
        accessibilityViewIsModal
        style={{
          backgroundColor: c.surface,
          borderRadius: radius.sheet,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
          overflow: 'hidden',
          flexShrink: 1,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 8, paddingTop: 8, minHeight: 52 }}>
          <Text accessibilityRole="header" style={[t.title, { color: c.ink, flex: 1 }]} numberOfLines={1}>
            {title}
          </Text>
          <IconButton name="close" label="Close" onPress={onClose} size={18} color={c.ink3} />
        </View>
        <ScrollView
          style={{ flexShrink: 1 }}
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: footer ? 8 : 20 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {children}
        </ScrollView>
        {footer ? <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 18 }}>{footer}</View> : null}
      </View>
    </BottomModal>
  );
}

/** Draws whatever `openActions(...)` asked for. Mounted once, in MainScreen. */
export function ActionSheetHost() {
  const { c } = useTheme();
  const spec = useActionSheet();
  const [shown, setShown] = useState<ActionSheetSpec | null>(spec);
  const after = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (spec) setShown(spec);
  }, [spec]);

  const pick = (fn: () => void) => {
    after.current = fn;
    closeActions();
  };
  const onClosed = () => {
    const fn = after.current;
    after.current = null;
    setShown(null);
    if (fn) setTimeout(fn, Platform.OS === 'ios' ? 120 : 0);
  };

  const block = {
    backgroundColor: c.surface,
    borderRadius: radius.sheet - 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.line,
    overflow: 'hidden' as const,
  };

  return (
    <BottomModal visible={!!spec} onClose={closeActions} onClosed={onClosed}>
      {shown ? (
        <View accessibilityViewIsModal style={{ gap: 8 }}>
          <View style={block}>
            {shown.title || shown.message ? (
              <View style={{ paddingHorizontal: 18, paddingTop: 14, paddingBottom: 12, alignItems: 'center' }}>
                {shown.title ? (
                  <Text style={[t.small, { color: c.ink2, fontWeight: '600', textAlign: 'center' }]} numberOfLines={2}>
                    {shown.title}
                  </Text>
                ) : null}
                {shown.message ? (
                  <Text style={[t.small, { color: c.ink3, textAlign: 'center', marginTop: 2 }]} numberOfLines={3}>
                    {shown.message}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {shown.actions.map((a, i) => {
              const color = a.destructive ? c.danger : c.ink;
              return (
                <View key={`${a.label}-${i}`}>
                  {i > 0 || shown.title || shown.message ? (
                    <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line }} />
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={a.label}
                    disabled={a.disabled}
                    onPress={() => pick(a.onPress)}
                    style={({ pressed }) => ({
                      minHeight: 54,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 14,
                      paddingHorizontal: 20,
                      backgroundColor: pressed ? c.surface2 : 'transparent',
                      opacity: a.disabled ? 0.4 : 1,
                    })}
                  >
                    {a.icon ? <Icon name={a.icon} size={19} color={a.destructive ? c.danger : c.ink2} /> : null}
                    <Text style={[t.body, { color, flex: 1 }]} numberOfLines={1}>
                      {a.label}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={closeActions}
            style={({ pressed }) => [block, { minHeight: 54, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? c.surface2 : c.surface }]}
          >
            <Text style={[t.body, { color: c.ink, fontWeight: '600' }]}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}
    </BottomModal>
  );
}

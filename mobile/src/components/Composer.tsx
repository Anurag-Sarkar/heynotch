// The composer, pinned to the bottom. Mic when empty (hold to talk, or tap to start and tap again to send);
// a send arrow once there's text.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { MAX_SECONDS, useRecorder } from '../native/recorder';
import * as haptics from '../native/haptics';
import { cancelVoice, startVoice, voiceChunk } from '../store/talk';
import { stopSpeaking } from '../native/speech';
import { nativeDriver, radius, sans, type as t, useTheme } from '../theme';
import { Icon } from './Icon';

type Props = {
  onSend: (text: string) => boolean;
  onSendAudio: (base64: string, liveId?: string | null) => boolean;
  connected: boolean;
  bottomInset: number;
  onError: (message: string) => void;
  autoFocus?: boolean;   // open with the keyboard up
  autoListen?: boolean;  // open already listening (tap the button again to send)
};

const HOLD_MS = 600; // shorter presses count as a tap: start listening, tap again to send

function Level({ level }: { level: number }) {
  const { c } = useTheme();
  const shape = [0.45, 0.7, 1, 0.8, 0.55, 0.9, 0.6];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height: 22 }}>
      {shape.map((k, i) => (
        <View
          key={i}
          style={{ width: 3, borderRadius: 2, backgroundColor: c.ink2, height: Math.max(3, Math.min(22, 3 + level * 22 * k)) }}
        />
      ))}
    </View>
  );
}

function PulseDot() {
  const { c } = useTheme();
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const a = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.35, duration: 600, easing: Easing.inOut(Easing.quad), useNativeDriver: nativeDriver }),
        Animated.timing(v, { toValue: 1, duration: 600, easing: Easing.inOut(Easing.quad), useNativeDriver: nativeDriver }),
      ]),
    );
    a.start();
    return () => a.stop();
  }, [v]);
  return <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.danger, opacity: v }} />;
}

export function Composer({ onSend, onSendAudio, connected, bottomInset, onError, autoFocus, autoListen }: Props) {
  const { c, scheme } = useTheme();
  const [text, setText] = useState('');
  const [webH, setWebH] = useState(36); // the web textarea doesn't grow by itself
  const rec = useRecorder();
  const [mode, setMode] = useState<'idle' | 'hold' | 'tap'>('idle');
  const modeRef = useRef<'idle' | 'starting' | 'hold' | 'tap'>('idle');
  const pressedAt = useRef(0);
  const released = useRef(false);

  const setM = (m: 'idle' | 'starting' | 'hold' | 'tap') => {
    modeRef.current = m;
    setMode(m === 'starting' ? 'hold' : m);
  };

  useEffect(() => {
    if (rec.error) onError(rec.error);
  }, [rec.error, onError]);

  const live = useRef<string | null>(null); // the voice message streaming to Notch while he talks

  const finish = useCallback(async () => {
    setM('idle');
    const id = live.current;
    live.current = null;
    const r = await rec.stop();
    if (!r) {
      if (id) cancelVoice(id);
      return;
    }
    if (r.seconds < 0.5) {
      if (id) cancelVoice(id);
      onError('Hold the mic a little longer, or tap it once to start talking.');
      return;
    }
    onSendAudio(r.base64, r.streamed ? id : null);
  }, [rec, onSendAudio, onError]);

  const cancel = useCallback(async () => {
    setM('idle');
    if (live.current) cancelVoice(live.current);
    live.current = null;
    await rec.cancel();
    haptics.tap();
  }, [rec]);

  // stop at the 30 s limit
  useEffect(() => {
    if (rec.recording && rec.seconds >= MAX_SECONDS) finish();
  }, [rec.recording, rec.seconds, finish]);

  // One button does it all, so the release (or the browser's click after it) never lands on a different button:
  //   idle: press starts listening. Held >= HOLD_MS: release sends. Shorter: keeps listening (tap mode).
  //   tap mode: the next tap sends.
  const startedThisPress = useRef(false);

  const voiceIn = async (fromClick = false) => {
    if (modeRef.current !== 'idle') return;
    startedThisPress.current = !fromClick;
    if (!connected) {
      haptics.warn();
      onError("Notch isn't connected right now.");
      return;
    }
    stopSpeaking();
    pressedAt.current = Date.now();
    released.current = fromClick;
    setM('starting');
    const id = startVoice();
    live.current = id;
    const ok = await rec.start(id ? (pcm) => voiceChunk(id, pcm) : undefined);
    if (!ok) {
      if (id) cancelVoice(id);
      live.current = null;
      setM('idle');
      return;
    }
    haptics.tap();
    // released while the mic was starting (or a permission prompt was up): stay on, tap to send
    setM(released.current ? 'tap' : 'hold');
  };

  const voiceOut = () => {
    released.current = true;
    if (modeRef.current === 'hold') {
      if (Date.now() - pressedAt.current >= HOLD_MS) finish();
      else setM('tap');
    }
  };

  const voicePress = () => {
    if (startedThisPress.current) {
      startedThisPress.current = false; // the press that started listening
      return;
    }
    if (modeRef.current === 'tap') finish();
    else if (modeRef.current === 'idle') voiceIn(true); // a click without press-in (some web input paths)
  };

  // opened from Home's mic: start listening once, as if the mic had been tapped
  const autoListened = useRef(false);
  useEffect(() => {
    if (!autoListen || autoListened.current || !connected) return;
    autoListened.current = true;
    voiceIn(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoListen, connected]);

  const send = () => {
    const v = text.trim();
    if (!v) return;
    if (onSend(v)) setText('');
  };

  const recording = mode !== 'idle' && rec.recording;
  const hasText = text.trim().length > 0;
  const secs = Math.floor(rec.seconds);

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: bottomInset }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'flex-end',
          backgroundColor: c.surface,
          borderRadius: radius.composer,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
          paddingLeft: recording ? 6 : 16,
          paddingRight: 6,
          paddingVertical: 6,
          minHeight: 50,
          shadowColor: '#000',
          shadowOpacity: scheme === 'light' ? 0.04 : 0,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 2 },
        }}
      >
        {recording ? (
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 }}>
            {mode === 'tap' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel recording"
                onPress={cancel}
                hitSlop={8}
                style={({ pressed }) => ({
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: pressed ? c.surface2 : 'transparent',
                })}
              >
                <Icon name="close" size={18} color={c.ink2} />
              </Pressable>
            ) : (
              <View style={{ width: 10 }} />
            )}
            <PulseDot />
            <Text style={[t.body, { color: c.ink, fontVariant: ['tabular-nums'] }]}>
              {`0:${String(secs).padStart(2, '0')}`}
            </Text>
            <Level level={rec.level} />
            <Text style={[t.small, { color: c.ink3, flex: 1 }]} numberOfLines={1}>
              {mode === 'hold' ? 'Release to send' : 'Listening'}
            </Text>
          </View>
        ) : (
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Message Notch"
            placeholderTextColor={c.ink3}
            autoFocus={autoFocus}
            multiline
            numberOfLines={Platform.OS === 'web' ? 1 : undefined}
            onContentSizeChange={(e) => {
              if (Platform.OS === 'web') setWebH(e.nativeEvent.contentSize.height);
            }}
            keyboardAppearance={scheme}
            selectionColor={c.accent}
            onKeyPress={(e) => {
              // web: Enter sends, Shift+Enter is a new line
              const ne = e.nativeEvent as unknown as { key: string; shiftKey?: boolean };
              if (Platform.OS === 'web' && ne.key === 'Enter' && !ne.shiftKey) {
                (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                send();
              }
            }}
            style={[
              t.body,
              {
                flex: 1,
                color: c.ink,
                maxHeight: 140,
                ...(Platform.OS === 'web' ? { height: Math.min(140, Math.max(36, webH)) } : null),
                paddingTop: Platform.OS === 'ios' ? 8 : 6,
                paddingBottom: Platform.OS === 'ios' ? 8 : 6,
                paddingRight: 8,
                fontFamily: sans,
              },
              Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
            ]}
          />
        )}

        {hasText && !recording ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send"
            onPress={send}
            style={({ pressed }) => ({
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: c.ink,
              opacity: !connected ? 0.35 : pressed ? 0.8 : 1,
            })}
          >
            <Icon name="send" size={18} color={c.onInk} strokeWidth={2} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={recording && mode === 'tap' ? 'Send voice message' : 'Hold to talk, or tap to start'}
            onPressIn={() => voiceIn()}
            onPressOut={voiceOut}
            onPress={voicePress}
            style={({ pressed }) => ({
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: recording ? c.ink : pressed ? c.surface2 : 'transparent',
              opacity: recording && pressed ? 0.8 : 1,
            })}
          >
            {recording && mode === 'tap' ? (
              <Icon name="send" size={18} color={c.onInk} strokeWidth={2} />
            ) : (
              <Icon name="mic" size={20} color={recording ? c.onInk : c.ink2} />
            )}
          </Pressable>
        )}
      </View>
    </View>
  );
}

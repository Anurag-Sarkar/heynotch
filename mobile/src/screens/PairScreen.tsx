// Shown until this phone is paired: scan the QR from Notch Desktop (or open its notch://pair link), or type the code.
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Mark } from '../components/Mark';
import { PrimaryButton, SecondaryButton, TextButton } from '../components/Controls';
import { Scanner } from '../components/Scanner';
import { DEFAULT_SERVER, type PairLink, type Pairing, cleanCode, hostOf, isLocalDev, redeem, webDefaultServer } from '../pairing';
import * as haptics from '../native/haptics';
import { mono, radius, type as t, useTheme } from '../theme';

type Props = {
  onPaired: (p: Pairing) => void;
  link: PairLink | null;        // a notch://pair link the app was opened with
  onLinkUsed: () => void;
  notice?: string;              // e.g. "This phone was unpaired."
  onSignIn?: () => void;        // back to signing in with an account
};

const TEST_SERVER = 'http://localhost:8799';
const TEST_CODE = 'TEST42';
const WEB = Platform.OS === 'web';

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  code,
  onSubmit,
  autoFocus,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  code?: boolean;
  onSubmit?: () => void;
  autoFocus?: boolean;
}) {
  const { c, scheme } = useTheme();
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={[t.label, { color: c.ink3, marginLeft: 4 }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={c.ink3}
        autoCapitalize={code ? 'characters' : 'none'}
        autoCorrect={false}
        spellCheck={false}
        autoComplete="off"
        keyboardType={code ? 'number-pad' : 'url'}
        keyboardAppearance={scheme}
        returnKeyType={code ? 'go' : 'next'}
        onSubmitEditing={onSubmit}
        autoFocus={autoFocus}
        maxLength={code ? 9 : 200}
        selectionColor={c.accent}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        style={[
          t.body,
          {
            height: 50,
            paddingHorizontal: 14,
            borderRadius: radius.control + 2,
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: focus ? c.accent : c.line,
            color: c.ink,
          },
          code ? { fontFamily: mono, fontSize: 20, letterSpacing: 6 } : null,
          Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
        ]}
      />
    </View>
  );
}

export function PairScreen({ onPaired, link, onLinkUsed, notice, onSignIn }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  // the web app has no camera scanning: straight to the code. When a Notch server serves the page (/app),
  // that server is the address, so only the code is left to type.
  const servedBy = WEB ? webDefaultServer() : '';
  const [manual, setManual] = useState(WEB);
  const [scanning, setScanning] = useState(false);
  const [server, setServer] = useState(servedBy || DEFAULT_SERVER);
  const [showServer, setShowServer] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);

  const pair = useCallback(
    async (theCode: string, urls: string[]) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      setError('');
      try {
        const p = await redeem(theCode, urls);
        haptics.receive();
        onPaired(p);
      } catch (e) {
        haptics.warn();
        setError(e instanceof Error ? e.message : "Couldn't pair.");
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [onPaired],
  );

  const takeLink = useCallback(
    (l: PairLink) => {
      setScanning(false);
      pair(l.code, l.urls.length ? l.urls : [server]);
    },
    [pair, server],
  );

  // opened from the iPhone Camera app with notch://pair?...
  useEffect(() => {
    if (!link) return;
    onLinkUsed();
    takeLink(link);
  }, [link, onLinkUsed, takeLink]);

  const submitManual = () => pair(code, [server]);

  const intro = (
    <View style={{ alignItems: 'center', paddingHorizontal: 32 }}>
      <Mark size={64} />
      <Text
        accessibilityRole="header"
        style={[t.greeting, { color: c.ink, marginTop: 28, textAlign: 'center' }]}
      >
        Pair with Notch
      </Text>
      <Text style={[t.body, { color: c.ink2, marginTop: 10, textAlign: 'center', maxWidth: 320 }]}>
        {!manual
          ? 'Scan the code from Notch Desktop (Settings › Add a device), or enter the code your robot gives you.'
          : 'Say "Hey Notch, pair a new device" and type the 6-digit code your robot reads out. Or use the code from Add a device on a computer that\'s already connected.'}
      </Text>
      {notice && !error ? (
        <Text style={[t.small, { color: c.warn, marginTop: 14, textAlign: 'center' }]}>{notice}</Text>
      ) : null}
    </View>
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: c.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 20,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={{ flex: 1, justifyContent: 'center', minHeight: manual ? 260 : 360 }}>{intro}</View>

        <View style={{ paddingHorizontal: 24, gap: 12, width: '100%', maxWidth: 480, alignSelf: 'center' }}>
          {error ? (
            <Text style={[t.small, { color: c.danger, textAlign: 'center', marginBottom: 4 }]}>{error}</Text>
          ) : null}

          {manual ? (
            <>
              <Field
                label="Code"
                value={code}
                onChangeText={(v) => setCode(cleanCode(v))}
                placeholder="123456"
                code
                onSubmit={submitManual}
                autoFocus
              />
              {servedBy ? null : showServer ? (
                <Field
                  label="Server address"
                  value={server}
                  onChangeText={setServer}
                  placeholder="192.168.1.20:8765"
                  onSubmit={submitManual}
                />
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                  <Text style={[t.small, { color: c.ink3 }]}>Server: {hostOf(server)}</Text>
                  <TextButton label="Change" color={c.ink2} onPress={() => setShowServer(true)} />
                </View>
              )}
              <PrimaryButton
                label={busy ? 'Pairing…' : 'Pair'}
                onPress={submitManual}
                busy={busy}
                disabled={!server.trim() || code.length < 4}
                style={{ marginTop: 8 }}
              />
              <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 24, marginTop: 4 }}>
                {!WEB ? (
                  <TextButton
                    label="Back"
                    color={c.ink2}
                    onPress={() => {
                      setManual(false);
                      setError('');
                    }}
                  />
                ) : null}
                {WEB && isLocalDev() && code !== TEST_CODE ? (
                  // dev shortcut for scripts/mock-server.js (code TEST42); served by the mock, its own address is kept
                  <TextButton
                    label="Use local test server"
                    color={c.ink3}
                    onPress={() => {
                      setServer(servedBy || TEST_SERVER);
                      setCode(TEST_CODE);
                    }}
                  />
                ) : null}
              </View>
            </>
          ) : busy ? (
            <PrimaryButton label="Pairing…" onPress={() => {}} busy />
          ) : (
            <>
              <PrimaryButton label="Scan code" icon="scan" onPress={() => setScanning(true)} />
              <SecondaryButton
                label="Enter code"
                onPress={() => {
                  setManual(true);
                  setError('');
                }}
              />
            </>
          )}
          {onSignIn ? (
            <View style={{ alignItems: 'center', marginTop: 8 }}>
              <TextButton label="Sign in with your account instead" color={c.ink2} onPress={onSignIn} />
            </View>
          ) : null}
        </View>
      </ScrollView>

      <Scanner
        visible={scanning}
        onClose={() => setScanning(false)}
        onManual={() => {
          setScanning(false);
          setManual(true);
        }}
        onCode={takeLink}
      />
    </KeyboardAvoidingView>
  );
}

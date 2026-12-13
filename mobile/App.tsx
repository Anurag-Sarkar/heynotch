// Notch for iPhone. Once paired it opens on Home (tabs: Home · Chats · Settings); the pairing screen until then.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Appearance, Platform, View, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import * as Linking from 'expo-linking';
import { connection } from './src/connection';
import { type PairLink, type Pairing, clearPairing, loadPairing, parsePairLink, redeem } from './src/pairing';
import { confirm, notify } from './src/native/confirm';
import { stopSpeaking } from './src/native/speech';
import { loadSeen } from './src/store/seen';
import { loadLocal } from './src/store/local';
import { forgetCache, loadCache } from './src/store/cache';
import { loadSettings, useSettings } from './src/store/settings';
import { resetTalk } from './src/store/talk';
import { ThemeContext, dark, light } from './src/theme';
import { MainScreen } from './src/screens/MainScreen';
import { PairScreen } from './src/screens/PairScreen';
import { SignInScreen } from './src/screens/SignInScreen';
import { signOut } from './src/account';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function App() {
  const [ready, setReady] = useState(false);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [notice, setNotice] = useState('');
  const [link, setLink] = useState<PairLink | null>(null);
  const [pairInstead, setPairInstead] = useState(false); // the old way: a code from Notch Desktop
  const prefs = useSettings();
  const system = useColorScheme();
  const unpairing = useRef(false); // our own "Unpair": the server's goodbye (4401) isn't news

  const scheme: 'light' | 'dark' =
    prefs.appearance === 'system' ? (system === 'dark' ? 'dark' : 'light') : prefs.appearance;
  const theme = useMemo(() => ({ scheme, c: scheme === 'dark' ? dark : light }), [scheme]);

  useEffect(() => {
    (async () => {
      await Promise.all([loadSettings(), loadSeen(), loadLocal(), loadCache()]);
      setPairing(await loadPairing());
      setReady(true);
      SplashScreen.hideAsync().catch(() => {});
    })();
  }, []);

  // native chrome (alerts, keyboard, sheets) follows the in-app choice too
  useEffect(() => {
    if (Platform.OS === 'web') return;
    try {
      Appearance.setColorScheme(prefs.appearance === 'system' ? 'unspecified' : prefs.appearance);
    } catch {
      // older runtimes
    }
  }, [prefs.appearance]);

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(theme.c.bg).catch(() => {});
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.body.style.backgroundColor = theme.c.bg;
      document.documentElement.style.colorScheme = scheme;
    }
  }, [theme, scheme]);

  // the connection lives as long as the pairing
  useEffect(() => {
    if (!pairing) return;
    connection.start(pairing);
    const off = connection.on('unauthorized', async () => {
      if (unpairing.current) return;
      connection.stop();
      await clearPairing();
      await forgetCache();
      resetTalk();
      setNotice(
        Platform.OS === 'web'
          ? 'This browser was unpaired. Pair it again to keep talking to Notch.'
          : 'This phone was unpaired. Pair it again to keep talking to Notch.',
      );
      setPairing(null);
    });
    return () => {
      off();
      connection.stop();
    };
  }, [pairing]);

  // notch://pair?c=...&u=... opened from the iPhone Camera app
  const url = Linking.useLinkingURL();
  useEffect(() => {
    const l = parsePairLink(url);
    if (l) setLink(l);
  }, [url]);

  // already paired and a new pairing link arrives: ask before switching
  useEffect(() => {
    if (!ready || !pairing || !link) return;
    const l = link;
    setLink(null);
    (async () => {
      const ok = await confirm(
        'Pair with this Notch?',
        'This phone is already paired. Pairing again replaces the current connection.',
        'Pair',
        false,
      );
      if (!ok) return;
      try {
        const p = await redeem(l.code, l.urls);
        resetTalk();
        setPairing(p);
      } catch (e) {
        notify("Couldn't pair", e instanceof Error ? e.message : 'Try again.');
      }
    })();
  }, [ready, pairing, link]);

  const onPaired = useCallback((p: Pairing) => {
    setNotice('');
    resetTalk();
    setPairing(p);
  }, []);

  const onUnpair = useCallback(async () => {
    unpairing.current = true;
    const saved = await loadPairing();
    if (saved?.session) await signOut(saved);   // signed in with an account: end that sign-in too
    const id = connection.snapshot.deviceId;
    if (id) connection.revoke(id); // best effort: also forget the token on the server
    stopSpeaking();
    await new Promise((r) => setTimeout(r, 150));
    connection.stop();
    await clearPairing();
    await forgetCache();
    resetTalk();
    setNotice('');
    setPairing(null);
    unpairing.current = false;
  }, []);

  const onLinkUsed = useCallback(() => setLink(null), []);

  return (
    <SafeAreaProvider>
      <ThemeContext.Provider value={theme}>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <View style={{ flex: 1, backgroundColor: theme.c.bg }}>
          {!ready ? null : pairing ? (
            <MainScreen onUnpair={onUnpair} />
          ) : pairInstead || link ? (
            <PairScreen
              onPaired={onPaired}
              link={link}
              onLinkUsed={onLinkUsed}
              notice={notice}
              onSignIn={() => setPairInstead(false)}
            />
          ) : (
            <SignInScreen onSignedIn={onPaired} onPairInstead={() => setPairInstead(true)} notice={notice} />
          )}
        </View>
      </ThemeContext.Provider>
    </SafeAreaProvider>
  );
}

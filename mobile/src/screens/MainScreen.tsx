// After pairing: three tabs, Home · Chats · Settings. Opens on Home. A tab stays mounted once visited (so its
// scroll position and search survive), and the tab bar steps aside while a conversation is open.
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionSheetHost } from '../components/Sheet';
import { PopupBanner } from '../components/PopupBanner';
import { TabBar, type TabKey } from '../components/TabBar';
import { Toast } from '../components/Toast';
import { connection } from '../connection';
import * as haptics from '../native/haptics';
import { useAlertsSeen } from '../store/seen';
import { useStore } from '../store/store';
import { sendText } from '../store/talk';
import { useTheme } from '../theme';
import { type ChatView, ChatsScreen } from './ChatsScreen';
import { HomeScreen } from './HomeScreen';
import { SettingsScreen } from './SettingsScreen';

const hidden = { display: 'none' } as const;
let n = 0;
const newScope = (p: string) => `${p}-${Date.now().toString(36)}-${++n}`;

export function MainScreen({ onUnpair }: { onUnpair: () => void }) {
  const { c } = useTheme();
  const [tab, setTab] = useState<TabKey>('home');
  const [mounted, setMounted] = useState<Record<TabKey, boolean>>({ home: true, chats: false, settings: false });
  const [view, setView] = useState<ChatView>({ kind: 'list' });
  const s = useStore(connection.store);
  const seen = useAlertsSeen();
  const insets = useSafeAreaInsets();

  const go = useCallback((k: TabKey) => {
    setTab((cur) => {
      if (cur !== k) haptics.select();
      return k;
    });
    setMounted((m) => (m[k] ? m : { ...m, [k]: true }));
  }, []);

  // focusT: open scrolled to the message from that time (search results, pins)
  const openThread = useCallback(
    (id: string, focusT?: number) => setView({ kind: 'thread', id, scope: newScope(`t-${id}`), focusT }),
    [],
  );

  /** A fresh composer view in Chats; with `text`, sends it straight away (Home's quick actions). */
  const openNew = useCallback(
    (opts: { focus?: 'type' | 'voice'; text?: string } = {}) => {
      const scope = newScope('n');
      if (opts.text) sendText(opts.text, scope);
      setView({ kind: 'new', scope, focus: opts.text ? undefined : opts.focus });
      go('chats');
    },
    [go],
  );

  const back = useCallback(() => setView({ kind: 'list' }), []);

  // a dot on Home when an alert came in since Home was last looked at
  const newest = s.alerts?.length ? s.alerts[0].t : 0;
  const homeDot = tab !== 'home' && seen !== null && newest > seen;
  const showTabs = !(tab === 'chats' && view.kind !== 'list');

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ flex: 1 }}>
        {mounted.home ? (
          <View style={[{ flex: 1 }, tab !== 'home' ? hidden : null]}>
            <HomeScreen
              active={tab === 'home'}
              onTalk={(how) => openNew({ focus: how })}
              onQuick={(text) => openNew({ text })}
            />
          </View>
        ) : null}
        {mounted.chats ? (
          <View style={[{ flex: 1 }, tab !== 'chats' ? hidden : null]}>
            <ChatsScreen
              active={tab === 'chats'}
              view={view}
              onOpen={openThread}
              onNew={() => openNew({ focus: 'type' })}
              onBack={back}
            />
          </View>
        ) : null}
        {mounted.settings ? (
          <View style={[{ flex: 1 }, tab !== 'settings' ? hidden : null]}>
            <SettingsScreen active={tab === 'settings'} onUnpair={onUnpair} />
          </View>
        ) : null}
      </View>
      {showTabs ? (
        <TabBar
          tab={tab}
          onChange={(k) => {
            if (k === tab && k === 'chats') setView({ kind: 'list' });
            go(k);
          }}
          dots={{ home: homeDot }}
        />
      ) : null}
      <Toast bottom={showTabs ? 54 + Math.max(insets.bottom - 4, 6) + 12 : Math.max(insets.bottom, 10) + 74} />
      <PopupBanner onOpen={() => go('home')} />
      <ActionSheetHost />
    </View>
  );
}

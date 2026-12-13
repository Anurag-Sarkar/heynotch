// Full-screen QR scanner for the pairing code (expo-camera). QR codes only; anything that isn't a
// notch://pair link is ignored with a short note. The web preview uses Scanner.web.tsx.
import { useEffect, useRef, useState } from 'react';
import { Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { type PairLink, parsePairLink } from '../pairing';
import * as haptics from '../native/haptics';
import { type as t } from '../theme';

type Props = { visible: boolean; onClose: () => void; onCode: (link: PairLink) => void; onManual: () => void };

const WHITE = '#FFFFFF';
const DIM = 'rgba(255,255,255,0.72)';

function Corners({ size }: { size: number }) {
  const arm = 28;
  const w = 3;
  const r = 18;
  const base = { position: 'absolute' as const, width: arm, height: arm, borderColor: WHITE };
  return (
    <View style={{ width: size, height: size }}>
      <View style={[base, { left: 0, top: 0, borderLeftWidth: w, borderTopWidth: w, borderTopLeftRadius: r }]} />
      <View style={[base, { right: 0, top: 0, borderRightWidth: w, borderTopWidth: w, borderTopRightRadius: r }]} />
      <View style={[base, { left: 0, bottom: 0, borderLeftWidth: w, borderBottomWidth: w, borderBottomLeftRadius: r }]} />
      <View style={[base, { right: 0, bottom: 0, borderRightWidth: w, borderBottomWidth: w, borderBottomRightRadius: r }]} />
    </View>
  );
}

export function Scanner({ visible, onClose, onCode, onManual }: Props) {
  const insets = useSafeAreaInsets();
  const [perm, requestPerm] = useCameraPermissions();
  const [note, setNote] = useState('');
  const done = useRef(false);
  const lastBad = useRef('');

  useEffect(() => {
    if (!visible) return;
    done.current = false;
    lastBad.current = '';
    setNote('');
    if (perm && !perm.granted && perm.canAskAgain) requestPerm();
  }, [visible, perm, requestPerm]);

  const onScanned = ({ data }: { data: string }) => {
    if (done.current) return;
    const link = parsePairLink(data);
    if (link) {
      done.current = true;
      haptics.receive();
      onCode(link);
      return;
    }
    if (lastBad.current !== data) {
      lastBad.current = data;
      haptics.warn();
      setNote("That isn't a Notch pairing code.");
    }
  };

  const denied = perm && !perm.granted && !perm.canAskAgain;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <StatusBar style="light" />
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {perm?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={onScanned}
          />
        ) : null}

        <View style={[StyleSheet.absoluteFill, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 20 }}>
            <Pressable accessibilityRole="button" onPress={onClose} hitSlop={12}>
              <Text style={[t.body, { color: WHITE, fontWeight: '600' }]}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={onManual} hitSlop={12}>
              <Text style={[t.body, { color: WHITE }]}>Enter code</Text>
            </Pressable>
          </View>

          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            {denied ? (
              <View style={{ paddingHorizontal: 40, alignItems: 'center', gap: 16 }}>
                <Text style={[t.body, { color: WHITE, textAlign: 'center' }]}>
                  Notch needs the camera to scan the pairing code.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => Linking.openSettings()}
                  style={({ pressed }) => ({
                    paddingHorizontal: 18,
                    paddingVertical: 10,
                    borderRadius: 999,
                    backgroundColor: pressed ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.18)',
                  })}
                >
                  <Text style={[t.body, { color: WHITE, fontWeight: '600' }]}>Open Settings</Text>
                </Pressable>
              </View>
            ) : (
              <Corners size={248} />
            )}
          </View>

          <View style={{ alignItems: 'center', paddingHorizontal: 32, gap: 6 }}>
            <Text style={[t.body, { color: WHITE, textAlign: 'center' }]}>
              {note || 'Point at the code in Notch Desktop'}
            </Text>
            <Text style={[t.small, { color: DIM, textAlign: 'center' }]}>Pair your phone shows it on the computer.</Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// Web preview: no camera scanning here. Point people to typing the code instead.
import { Modal, Text, View } from 'react-native';
import type { PairLink } from '../pairing';
import { type as t, useTheme } from '../theme';
import { PrimaryButton, TextButton } from './Controls';
import { Icon } from './Icon';

type Props = { visible: boolean; onClose: () => void; onCode: (link: PairLink) => void; onManual: () => void };

export function Scanner({ visible, onClose, onManual }: Props) {
  const { c } = useTheme();
  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.scrim, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <View
          style={{
            width: '100%',
            maxWidth: 360,
            backgroundColor: c.surface,
            borderRadius: 20,
            padding: 24,
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Icon name="scan" size={28} color={c.ink2} />
          <Text style={[t.body, { color: c.ink, textAlign: 'center' }]}>
            Scanning works in the iPhone app. Here, enter the code instead.
          </Text>
          <PrimaryButton label="Enter code" onPress={onManual} style={{ alignSelf: 'stretch', marginTop: 8 }} />
          <TextButton label="Cancel" onPress={onClose} color={c.ink2} />
        </View>
      </View>
    </Modal>
  );
}

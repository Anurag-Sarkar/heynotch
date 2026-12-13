// A yes/no question in the system's own dialog.
import { Alert } from 'react-native';

export function confirm(title: string, message: string, yes: string, destructive = true, no = 'Cancel'): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: no, style: 'cancel', onPress: () => resolve(false) },
        { text: yes, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

export function notify(title: string, message: string) {
  Alert.alert(title, message);
}

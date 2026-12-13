// Where a message came from, as tiny icons: said to the robot (mic), typed on a computer (laptop) or on the
// phone / web app (phone). So you can tell typed from spoken at a glance.
import { View } from 'react-native';
import { useTheme } from '../theme';
import { Icon, type IconName } from './Icon';

export function sourceIcon(source: string | undefined): IconName | null {
  switch (source) {
    case 'voice':
      return 'mic';
    case 'computer':
    case 'desktop':
      return 'laptop';
    case 'phone':
    case 'web':
      return 'phone';
    default:
      return null;
  }
}

export function sourceLabel(source: string | undefined): string {
  switch (source) {
    case 'voice':
      return 'Said to Notch';
    case 'computer':
    case 'desktop':
      return 'Typed on a computer';
    case 'phone':
      return 'Typed on the phone';
    case 'web':
      return 'Typed in the web app';
    default:
      return '';
  }
}

export function Sources({ sources, size = 14, color }: { sources: string[]; size?: number; color?: string }) {
  const { c } = useTheme();
  const icons = Array.from(new Set(sources.map(sourceIcon).filter(Boolean))) as IconName[];
  if (!icons.length) return null;
  return (
    <View
      style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}
      accessibilityLabel={sources.map(sourceLabel).filter(Boolean).join(', ')}
    >
      {icons.map((n) => (
        <Icon key={n} name={n} size={size} color={color ?? c.ink3} strokeWidth={1.8} />
      ))}
    </View>
  );
}

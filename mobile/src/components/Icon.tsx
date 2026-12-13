// Line icons, 1.7 px stroke on a 24 px grid.
import Svg, { Circle, Path, Rect } from 'react-native-svg';

export type IconName =
  | 'activity'
  | 'settings'
  | 'mic'
  | 'send'
  | 'close'
  | 'check'
  | 'cross'
  | 'chevronRight'
  | 'chevronDown'
  | 'scan'
  | 'laptop'
  | 'phone'
  | 'stop'
  | 'keyboard'
  | 'refresh'
  | 'minus'
  | 'plus'
  | 'home'
  | 'chats'
  | 'search'
  | 'chevronLeft'
  | 'compose'
  | 'bell'
  | 'timer'
  | 'printer'
  | 'folder'
  | 'bookmark'
  | 'sparkle'
  | 'approval'
  | 'alert'
  | 'whatsapp'
  | 'eye'
  | 'saved'
  | 'moon'
  | 'micOff'
  | 'more'
  | 'pin'
  | 'trash'
  | 'edit'
  | 'wifi'
  | 'power'
  | 'reply'
  | 'clock'
  | 'bolt'
  | 'play'
  | 'terminal'
  | 'sun';

type Props = { name: IconName; size?: number; color: string; strokeWidth?: number };

export function Icon({ name, size = 20, color, strokeWidth = 1.7 }: Props) {
  const p = { stroke: color, strokeWidth, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === 'activity' && <Path d="M3 12h4l2.5-6.5 5 13L17 12h4" {...p} />}
      {name === 'settings' && (
        <>
          <Path d="M4 7h9M17 7h3M4 17h3M11 17h9" {...p} />
          <Circle cx="15" cy="7" r="2" {...p} />
          <Circle cx="9" cy="17" r="2" {...p} />
        </>
      )}
      {name === 'mic' && (
        <>
          <Rect x="9" y="3" width="6" height="11" rx="3" {...p} />
          <Path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" {...p} />
        </>
      )}
      {name === 'send' && <Path d="M12 19V5M6 11l6-6 6 6" {...p} />}
      {name === 'close' && <Path d="M6 6l12 12M18 6L6 18" {...p} />}
      {name === 'minus' && <Path d="M5 12h14" {...p} />}
      {name === 'plus' && <Path d="M5 12h14M12 5v14" {...p} />}
      {name === 'check' && <Path d="M5 12.5l4.5 4.5L19 7.5" {...p} />}
      {name === 'cross' && <Path d="M7 7l10 10M17 7L7 17" {...p} />}
      {name === 'chevronRight' && <Path d="M9.5 6l6 6-6 6" {...p} />}
      {name === 'chevronDown' && <Path d="M6 9.5l6 6 6-6" {...p} />}
      {name === 'scan' && (
        <>
          <Path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" {...p} />
          <Path d="M8 12h8" {...p} />
        </>
      )}
      {name === 'laptop' && (
        <>
          <Rect x="4.5" y="5" width="15" height="10.5" rx="1.8" {...p} />
          <Path d="M2.5 19h19" {...p} />
        </>
      )}
      {name === 'phone' && (
        <>
          <Rect x="7" y="3" width="10" height="18" rx="2.4" {...p} />
          <Path d="M11 18h2" {...p} />
        </>
      )}
      {name === 'stop' && <Rect x="7" y="7" width="10" height="10" rx="2" fill={color} />}
      {name === 'keyboard' && (
        <>
          <Rect x="3" y="6" width="18" height="12" rx="2" {...p} />
          <Path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" {...p} />
        </>
      )}
      {name === 'refresh' && <Path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" {...p} />}
      {name === 'home' && (
        <>
          <Path d="M3.5 11 12 4l8.5 7" {...p} />
          <Path d="M6 9.4V19a1 1 0 0 0 1 1h3.5v-5.2h3V20H17a1 1 0 0 0 1-1V9.4" {...p} />
        </>
      )}
      {name === 'chats' && (
        <Path d="M20 11.5c0 4.1-3.6 7.5-8 7.5-1.2 0-2.3-.2-3.4-.7L4 19.5l1.2-3.6A7.2 7.2 0 0 1 4 11.5C4 7.4 7.6 4 12 4s8 3.4 8 7.5z" {...p} />
      )}
      {name === 'search' && (
        <>
          <Circle cx="11" cy="11" r="6.5" {...p} />
          <Path d="M16 16l4 4" {...p} />
        </>
      )}
      {name === 'chevronLeft' && <Path d="M14.5 6l-6 6 6 6" {...p} />}
      {name === 'compose' && (
        <>
          <Path d="M11.5 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5" {...p} />
          <Path d="M17.6 3.9a1.9 1.9 0 0 1 2.7 2.7L12.5 14.4 9 15l.6-3.5z" {...p} />
        </>
      )}
      {name === 'bell' && (
        <>
          <Path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2H5z" {...p} />
          <Path d="M10 20.5a2.1 2.1 0 0 0 4 0" {...p} />
        </>
      )}
      {name === 'timer' && (
        <>
          <Circle cx="12" cy="13.5" r="7" {...p} />
          <Path d="M12 10v3.5l2.2 1.6M9.5 3h5" {...p} />
        </>
      )}
      {name === 'printer' && (
        <>
          <Path d="M7 9V4.5h10V9M7 16.5H5.5a1.5 1.5 0 0 1-1.5-1.5v-4.5A1.5 1.5 0 0 1 5.5 9h13a1.5 1.5 0 0 1 1.5 1.5V15a1.5 1.5 0 0 1-1.5 1.5H17" {...p} />
          <Rect x="7" y="13.5" width="10" height="6.5" rx="1" {...p} />
        </>
      )}
      {name === 'folder' && (
        <Path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" {...p} />
      )}
      {name === 'bookmark' && <Path d="M7.5 4h9a1 1 0 0 1 1 1v15l-5.5-3.8L6.5 20V5a1 1 0 0 1 1-1z" {...p} />}
      {name === 'sparkle' && (
        <Path d="M12 3.5l1.7 5a2 2 0 0 0 1.3 1.3l5 1.7-5 1.7a2 2 0 0 0-1.3 1.3l-1.7 5-1.7-5a2 2 0 0 0-1.3-1.3l-5-1.7 5-1.7a2 2 0 0 0 1.3-1.3z" {...p} />
      )}
      {name === 'approval' && (
        <>
          <Path d="M12 3.5l7 2.6v5.4c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6.1z" {...p} />
          <Path d="M9.2 12.2l2 2 3.8-3.9" {...p} />
        </>
      )}
      {name === 'alert' && (
        <>
          <Path d="M10.3 4.9a2 2 0 0 1 3.4 0l6.8 11.8a2 2 0 0 1-1.7 3H5.2a2 2 0 0 1-1.7-3z" {...p} />
          <Path d="M12 10v3.5M12 16.6h.01" {...p} />
        </>
      )}
      {name === 'whatsapp' && (
        <>
          <Path d="M20 12a8 8 0 0 1-11.7 7.1L4 20l1-4.1A8 8 0 1 1 20 12z" {...p} />
          <Path d="M9 10.5c.3 1.9 2.1 3.8 4.4 4.3" {...p} />
        </>
      )}
      {name === 'eye' && (
        <>
          <Path d="M2.8 12S6 6 12 6s9.2 6 9.2 6-3.2 6-9.2 6-9.2-6-9.2-6z" {...p} />
          <Circle cx="12" cy="12" r="2.6" {...p} />
        </>
      )}
      {name === 'saved' && (
        <>
          <Path d="M7.2 18.5a4.2 4.2 0 0 1-.5-8.4 5.5 5.5 0 0 1 10.6-.7 4.6 4.6 0 0 1-.3 9.1z" {...p} />
          <Path d="M9.6 14l1.8 1.8 3.4-3.4" {...p} />
        </>
      )}
      {name === 'moon' && <Path d="M19.5 14.6A7.6 7.6 0 0 1 9.4 4.5a7.6 7.6 0 1 0 10.1 10.1z" {...p} />}
      {name === 'micOff' && (
        <>
          <Path d="M15 10.5V6a3 3 0 0 0-5.8-1M9 9v2a3 3 0 0 0 4.6 2.5" {...p} />
          <Path d="M5.5 11a6.5 6.5 0 0 0 10.4 5.2M18.5 11c0 .8-.1 1.5-.4 2.2M12 17.5V21M4 4l16 16" {...p} />
        </>
      )}
      {name === 'more' && (
        <>
          <Circle cx="6" cy="12" r="1.5" fill={color} />
          <Circle cx="12" cy="12" r="1.5" fill={color} />
          <Circle cx="18" cy="12" r="1.5" fill={color} />
        </>
      )}
      {name === 'pin' && (
        <>
          <Path d="M9.5 4h5l-.8 5.2 3.3 3.3V14H7v-1.5l3.3-3.3z" {...p} />
          <Path d="M12 14v6" {...p} />
        </>
      )}
      {name === 'trash' && (
        <>
          <Path d="M4.5 7h15M10 4h4M6.5 7l.8 11.3A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.7L17.5 7" {...p} />
          <Path d="M10 11v5M14 11v5" {...p} />
        </>
      )}
      {name === 'edit' && (
        <>
          <Path d="M15.2 5.3a2.1 2.1 0 0 1 3 3L8.5 18 4.5 19.5 6 15.5z" {...p} />
          <Path d="M13.5 7l3.5 3.5" {...p} />
        </>
      )}
      {name === 'wifi' && (
        <>
          <Path d="M3 9.5a13 13 0 0 1 18 0M6 12.7a8.6 8.6 0 0 1 12 0M9 15.8a4.2 4.2 0 0 1 6 0" {...p} />
          <Circle cx="12" cy="19" r="1" fill={color} />
        </>
      )}
      {name === 'power' && (
        <>
          <Path d="M12 3.5v8" {...p} />
          <Path d="M7.2 6.5a7.5 7.5 0 1 0 9.6 0" {...p} />
        </>
      )}
      {name === 'reply' && (
        <>
          <Path d="M9.5 7.5 5 12l4.5 4.5" {...p} />
          <Path d="M5.5 12H14a5 5 0 0 1 5 5v1.5" {...p} />
        </>
      )}
      {name === 'clock' && (
        <>
          <Circle cx="12" cy="12" r="8" {...p} />
          <Path d="M12 7.5V12l3 2" {...p} />
        </>
      )}
      {name === 'bolt' && <Path d="M13 3 5.5 13.5H11L10 21l7.5-10.5H12z" {...p} />}
      {name === 'play' && <Path d="M8 5.8v12.4a.8.8 0 0 0 1.2.7l9.6-6.2a.8.8 0 0 0 0-1.4L9.2 5.1a.8.8 0 0 0-1.2.7z" {...p} />}
      {name === 'terminal' && (
        <>
          <Rect x="3.5" y="5" width="17" height="14" rx="2" {...p} />
          <Path d="M7.5 10l2.5 2-2.5 2M12.5 14.5h4" {...p} />
        </>
      )}
      {name === 'sun' && (
        <>
          <Circle cx="12" cy="12" r="3.8" {...p} />
          <Path d="M12 3v1.8M12 19.2V21M3 12h1.8M19.2 12H21M5.6 5.6l1.3 1.3M17.1 17.1l1.3 1.3M5.6 18.4l1.3-1.3M17.1 6.9l1.3-1.3" {...p} />
        </>
      )}
    </Svg>
  );
}

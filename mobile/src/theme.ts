// Design tokens from DESIGN.md. Almost monochrome warm neutrals; colour only for meaning.
import { createContext, useContext } from 'react';
import { Platform } from 'react-native';

export type Colors = {
  bg: string;
  surface: string;
  surface2: string;
  line: string;
  ink: string;
  ink2: string;
  ink3: string;
  onInk: string;
  accent: string;
  ok: string;
  warn: string;
  danger: string;
  scrim: string;
};

export const light: Colors = {
  bg: '#FAF9F7',
  surface: '#FFFFFF',
  surface2: '#F2F0EC',
  line: '#E7E4DE',
  ink: '#1A1A19',
  ink2: '#6B6862',
  ink3: '#A19D95',
  onInk: '#FAF9F7',
  accent: '#C96442',
  ok: '#3F8F5F',
  warn: '#B7791F',
  danger: '#C2453A',
  scrim: 'rgba(20,20,19,0.28)',
};

export const dark: Colors = {
  bg: '#141413',
  surface: '#1C1C1B',
  surface2: '#262624',
  line: '#2F2E2B',
  ink: '#ECEAE4',
  ink2: '#A3A09A',
  ink3: '#6E6B66',
  onInk: '#141413',
  accent: '#D97757',
  ok: '#5BB07A',
  warn: '#D9A443',
  danger: '#E06C5F',
  scrim: 'rgba(0,0,0,0.5)',
};

// The Notch mark is the same in both themes.
export const mark = { body: '#17171A', eyes: '#F6F3EA' };

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 };

// Content column: full width on a phone, a calm reading width on a big browser window.
export const page = { width: '100%', maxWidth: 640, alignSelf: 'center' } as const;
export const radius = { control: 10, card: 14, bubble: 18, sheet: 20, composer: 24, pill: 999 };

// Serif only for the greeting and page titles. On iOS "ui-serif" is the system serif (New York).
export const serif = Platform.select({
  ios: 'ui-serif',
  web: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif',
  default: 'serif',
});

export const sans = Platform.select({
  web: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
  default: undefined,
});

export const mono = Platform.select({
  ios: 'Menlo',
  web: 'ui-monospace, "SF Mono", Menlo, monospace',
  default: 'monospace',
});

export const type = {
  body: { fontSize: 16, lineHeight: 24, fontFamily: sans },
  small: { fontSize: 13, lineHeight: 18, fontFamily: sans },
  tiny: { fontSize: 12, lineHeight: 16, fontFamily: sans },
  label: { fontSize: 11, lineHeight: 14, letterSpacing: 0.66, textTransform: 'uppercase' as const, fontFamily: sans },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '600' as const, fontFamily: sans },
  greeting: { fontSize: 30, lineHeight: 36, letterSpacing: -0.5, fontFamily: serif, fontWeight: '400' as const },
};

// Animated's native driver doesn't exist on web
export const nativeDriver = Platform.OS !== 'web';

export type Theme = { scheme: 'light' | 'dark'; c: Colors };

export const ThemeContext = createContext<Theme>({ scheme: 'light', c: light });
export const useTheme = () => useContext(ThemeContext);

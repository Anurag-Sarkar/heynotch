// Web: the last things Notch told this browser, in localStorage (see cacheFile.ts).
const KEY = 'notch.cache';

export async function readCache(): Promise<string | null> {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export async function writeCache(text: string): Promise<void> {
  try {
    window.localStorage.setItem(KEY, text);
  } catch {
    // full or private mode
  }
}

export async function clearCache(): Promise<void> {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

// The last things Notch told this phone (Home and the chat list), kept as one JSON file in the app's documents
// folder so Home can show them before the connection is up, or when Notch can't be reached. Too big for the
// Keychain (storage.ts). Web: cacheFile.web.ts (localStorage).
import { File, Paths } from 'expo-file-system';

const file = () => new File(Paths.document, 'notch-cache.json');

export async function readCache(): Promise<string | null> {
  try {
    const f = file();
    return f.exists ? await f.text() : null;
  } catch {
    return null;
  }
}

export async function writeCache(text: string): Promise<void> {
  try {
    const f = file();
    if (!f.exists) f.create();
    await f.write(text);
  } catch {
    // a full disk or the like: Home just won't have it next time
  }
}

export async function clearCache(): Promise<void> {
  try {
    const f = file();
    if (f.exists) f.delete();
  } catch {
    // already gone
  }
}

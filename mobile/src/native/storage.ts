// Small key-value storage. iPhone: the Keychain (expo-secure-store). Web preview: localStorage (storage.web.ts).
import * as SecureStore from 'expo-secure-store';

const opts = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

export async function getItem(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key, opts);
  } catch {
    return null;
  }
}

export async function setItem(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, opts);
}

export async function deleteItem(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key, opts);
  } catch {
    // already gone
  }
}

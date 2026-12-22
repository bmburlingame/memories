import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

const DEVICE_KEY = "photovault.deviceId";
const HIDE_KEY = "photovault.hideUploaded";

let deviceId: Promise<string> | null = null;

/** A random id for this install, so the vault can remember what this phone has uploaded. */
export function getDeviceId(): Promise<string> {
  deviceId ??= (async () => {
    const saved = await SecureStore.getItemAsync(DEVICE_KEY);
    if (saved) return saved;
    const created = Crypto.randomUUID();
    await SecureStore.setItemAsync(DEVICE_KEY, created);
    return created;
  })().catch((error) => {
    deviceId = null;
    throw error;
  });
  return deviceId;
}

export async function loadHideUploaded(): Promise<boolean> {
  return (await SecureStore.getItemAsync(HIDE_KEY).catch(() => null)) !== "off";
}

export function saveHideUploaded(hide: boolean): void {
  SecureStore.setItemAsync(HIDE_KEY, hide ? "on" : "off").catch(() => undefined);
}

import type { AssetView, DeviceUpload } from "./types";

interface PhoneFile {
  filename: string;
  creationTime: number;
  width: number;
  height: number;
}

// Capture dates in photos often carry no time zone, so allow for the widest difference between zones.
const SAME_PHOTO_MS = 26 * 60 * 60 * 1000;

const key = (name: string) => name.trim().toLowerCase();

function isSamePhoto(file: PhoneFile, asset: AssetView): boolean {
  if (asset.capturedAtSource === "metadata" && file.creationTime) {
    return Math.abs(Date.parse(asset.capturedAt) - file.creationTime) <= SAME_PHOTO_MS;
  }
  if (!asset.width || !asset.height || !file.width || !file.height) return true;
  const sides = (width: number, height: number) => `${Math.min(width, height)}x${Math.max(width, height)}`;
  return sides(asset.width, asset.height) === sides(file.width, file.height);
}

/**
 * Tells whether a photo on this phone is already in the vault: either this phone uploaded it, or the vault has a
 * photo with the same name that was also taken around the same time. A matching name alone is not enough, because
 * every iPhone has an IMG_0001.
 */
export function uploadedMatcher(uploads: DeviceUpload[], library: AssetView[]): (file: PhoneFile) => boolean {
  const mine = new Map<string, DeviceUpload[]>();
  for (const upload of uploads) mine.set(key(upload.fileName), [...(mine.get(key(upload.fileName)) ?? []), upload]);
  const vault = new Map<string, AssetView[]>();
  for (const asset of library) vault.set(key(asset.fileName), [...(vault.get(key(asset.fileName)) ?? []), asset]);
  return (file) => {
    const name = key(file.filename ?? "");
    if (!name) return false;
    return Boolean(mine.get(name)?.some((upload) => !upload.takenAt || !file.creationTime || upload.takenAt === Math.round(file.creationTime)))
      || Boolean(vault.get(name)?.some((asset) => isSamePhoto(file, asset)));
  };
}

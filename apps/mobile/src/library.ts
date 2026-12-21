import * as MediaLibrary from "expo-media-library/legacy";

export type DeviceAsset = MediaLibrary.Asset & {
  displayUri?: string;
};

const DISPLAY_URI_CONCURRENCY = 3;
const displayUriCache = new Map<string, string | undefined>();
const displayUriInflight = new Map<string, Promise<string | undefined>>();
let displayUriActive = 0;
const displayUriWaiters: (() => void)[] = [];
let displayUriPaused = false;
const displayUriIdleWaiters: (() => void)[] = [];

function hasLibraryAccess(permission: MediaLibrary.PermissionResponse): boolean {
  return permission.granted || permission.accessPrivileges === "limited";
}

export function isDisplayableUri(uri: string | undefined): uri is string {
  return typeof uri === "string" && uri.length > 0 && !uri.startsWith("ph://");
}

async function resolveAssetInfo(asset: MediaLibrary.Asset, downloadFromNetwork: boolean): Promise<MediaLibrary.AssetInfo> {
  return MediaLibrary.getAssetInfoAsync(asset, { shouldDownloadFromNetwork: downloadFromNetwork });
}

export function setDisplayUriWorkPaused(paused: boolean) {
  displayUriPaused = paused;
  if (!paused) {
    while (displayUriIdleWaiters.length) displayUriIdleWaiters.shift()?.();
  }
}

async function waitForDisplayUriWork() {
  while (displayUriPaused) {
    await new Promise<void>((resolve) => {
      displayUriIdleWaiters.push(resolve);
    });
  }
}

async function withDisplayUriSlot<T>(work: () => Promise<T>): Promise<T> {
  while (displayUriActive >= DISPLAY_URI_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      displayUriWaiters.push(resolve);
    });
  }
  displayUriActive += 1;
  try {
    return await work();
  } finally {
    displayUriActive -= 1;
    displayUriWaiters.shift()?.();
  }
}

async function lookupDisplayUri(asset: MediaLibrary.Asset): Promise<string | undefined> {
  if (isDisplayableUri(asset.uri)) return asset.uri;
  try {
    const local = await resolveAssetInfo(asset, false);
    if (isDisplayableUri(local.localUri)) return local.localUri;
    const downloaded = await resolveAssetInfo(asset, true);
    if (isDisplayableUri(downloaded.localUri)) return downloaded.localUri;
  } catch {
    return undefined;
  }
  return undefined;
}

export function peekDisplayUri(asset: DeviceAsset): string | undefined {
  if (isDisplayableUri(asset.displayUri)) return asset.displayUri;
  if (isDisplayableUri(asset.uri)) return asset.uri;
  const cached = displayUriCache.get(asset.id);
  return isDisplayableUri(cached) ? cached : undefined;
}

export function hasResolvedDisplayUri(asset: DeviceAsset): boolean {
  return Boolean(peekDisplayUri(asset)) || displayUriCache.has(asset.id);
}

export async function resolveDisplayUri(asset: DeviceAsset): Promise<string | undefined> {
  const ready = peekDisplayUri(asset);
  if (ready) return ready;
  if (displayUriCache.has(asset.id)) return displayUriCache.get(asset.id);
  const pending = displayUriInflight.get(asset.id);
  if (pending) return pending;
  const request = waitForDisplayUriWork()
    .then(() => withDisplayUriSlot(() => lookupDisplayUri(asset)))
    .then((uri) => {
      displayUriCache.set(asset.id, uri);
      displayUriInflight.delete(asset.id);
      return uri;
    });
  displayUriInflight.set(asset.id, request);
  return request;
}

export async function requestLibraryAccess(): Promise<boolean> {
  const current = await MediaLibrary.getPermissionsAsync();
  if (hasLibraryAccess(current)) return true;
  const next = await MediaLibrary.requestPermissionsAsync();
  return hasLibraryAccess(next);
}

export async function requestLibraryWriteAccess(): Promise<boolean> {
  const current = await MediaLibrary.getPermissionsAsync(true);
  if (current.granted) return true;
  const next = await MediaLibrary.requestPermissionsAsync(true);
  return next.granted;
}

export async function saveToDeviceLibrary(localUri: string): Promise<void> {
  const allowed = await requestLibraryWriteAccess();
  if (!allowed) {
    throw new Error("Photo library write access is off. Enable it in Settings to save copies to this phone.");
  }
  await MediaLibrary.saveToLibraryAsync(localUri);
}

export async function loadDeviceLibrary(after?: string): Promise<MediaLibrary.PagedInfo<DeviceAsset>> {
  const page = await MediaLibrary.getAssetsAsync({
    first: 80,
    after,
    mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
    sortBy: [MediaLibrary.SortBy.creationTime],
  });
  const assets = page.assets.map((asset) => ({
    ...asset,
    displayUri: peekDisplayUri(asset),
  }));
  return { ...page, assets };
}

export async function resolveLocalFile(asset: DeviceAsset): Promise<{ uri: string; fileName: string; contentType: string }> {
  const info = await resolveAssetInfo(asset, true);
  const uri = isDisplayableUri(info.localUri) ? info.localUri : isDisplayableUri(asset.displayUri) ? asset.displayUri : isDisplayableUri(info.uri) ? info.uri : undefined;
  if (!uri) {
    throw new Error("Could not resolve a local file for this photo or video.");
  }
  const fileName = info.filename || `${asset.id}.${asset.mediaType === "video" ? "mov" : "jpg"}`;
  const lower = fileName.toLowerCase();
  const contentType = asset.mediaType === "video"
    ? lower.endsWith(".mp4") ? "video/mp4" : "video/quicktime"
    : lower.endsWith(".png") ? "image/png"
    : lower.endsWith(".heic") || lower.endsWith(".heif") ? "image/heic"
    : "image/jpeg";
  return { uri, fileName, contentType };
}

import * as MediaLibrary from "expo-media-library/legacy";

export type DeviceAsset = MediaLibrary.Asset;

function hasLibraryAccess(permission: MediaLibrary.PermissionResponse): boolean {
  return permission.granted || permission.accessPrivileges === "limited";
}

function isDisplayableUri(uri: string | undefined): uri is string {
  return typeof uri === "string" && uri.length > 0 && !uri.startsWith("ph://");
}

async function resolveAssetInfo(asset: MediaLibrary.Asset, downloadFromNetwork: boolean): Promise<MediaLibrary.AssetInfo> {
  return MediaLibrary.getAssetInfoAsync(asset, { shouldDownloadFromNetwork: downloadFromNetwork });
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

export async function loadDeviceLibrary(after?: string, first = 90): Promise<MediaLibrary.PagedInfo<DeviceAsset>> {
  return MediaLibrary.getAssetsAsync({
    first,
    after,
    mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
    sortBy: [MediaLibrary.SortBy.creationTime],
  });
}

export async function resolveLocalFile(asset: DeviceAsset): Promise<{ uri: string; fileName: string; contentType: string }> {
  const info = await resolveAssetInfo(asset, true);
  const uri = isDisplayableUri(info.localUri) ? info.localUri : isDisplayableUri(info.uri) ? info.uri : undefined;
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

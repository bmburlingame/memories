import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { api } from "./api";
import { saveToDeviceLibrary } from "./library";
import { downloadUrl, type AssetView } from "./types";

function extensionFor(asset: AssetView): string {
  const fromName = asset.fileName.split(".").pop()?.toLowerCase();
  if (fromName && fromName !== asset.fileName.toLowerCase()) return fromName;
  return asset.type === "video" ? "mp4" : "jpg";
}

function mimeFor(asset: AssetView): string {
  if (asset.type === "video") return "video/mp4";
  const ext = extensionFor(asset);
  if (ext === "png") return "image/png";
  if (ext === "heic" || ext === "heif") return "image/heic";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
}

export async function downloadAssetFile(asset: AssetView): Promise<File> {
  const detail = asset.originalUrl ? asset : (await api.getAsset(asset.id)).asset;
  const url = downloadUrl(detail);
  if (!url) throw new Error("No file is available to download yet.");
  const destination = new File(Paths.cache, `${detail.id}.${extensionFor(detail)}`);
  if (destination.exists) destination.delete();
  return File.downloadFileAsync(url, destination);
}

export async function saveAssetToDevice(asset: AssetView): Promise<void> {
  const file = await downloadAssetFile(asset);
  await saveToDeviceLibrary(file.uri);
}

export async function shareAsset(asset: AssetView): Promise<void> {
  const file = await downloadAssetFile(asset);
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error("Sharing is not available on this device.");
  }
  await Sharing.shareAsync(file.uri, {
    mimeType: mimeFor(asset),
    dialogTitle: asset.fileName,
  });
}

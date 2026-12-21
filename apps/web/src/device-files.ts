import type { AssetView } from "@photovault/shared";
import { api } from "./api";
import { mediaUrl } from "./format";

async function fetchAssetFile(id: string): Promise<File> {
  // Always re-read the asset: signed original URLs only last a minute.
  const { asset } = await api.getAsset(id);
  const url = asset.originalUrl ?? mediaUrl(asset, asset.type === "video" ? "proxy" : "preview");
  if (!url) throw new Error("No file is available to download yet.");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const blob = await response.blob();
  return new File([blob], asset.fileName, { type: asset.contentType || blob.type });
}

function saveFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function saveAssetToDevice(id: string): Promise<void> {
  saveFile(await fetchAssetFile(id));
}

let shareReady: { id: string; file: File } | null = null;

/** Opens the system share sheet, or downloads the file where the browser has none. Returns a message to show, if any. */
export async function shareAsset(asset: AssetView): Promise<string | null> {
  const file = shareReady?.id === asset.id ? shareReady.file : await fetchAssetFile(asset.id);
  if (!navigator.canShare?.({ files: [file] })) {
    saveFile(file);
    return "This browser cannot share files, so the original was downloaded instead.";
  }
  shareReady = { id: asset.id, file };
  try {
    await navigator.share({ files: [file], title: asset.fileName });
    shareReady = null;
    return null;
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === "AbortError") return null;
    // Large downloads can outlast the browser's tap permission; the file is ready, so a second tap works.
    if (name === "NotAllowedError") return "Ready to share. Click Share again.";
    throw error;
  }
}

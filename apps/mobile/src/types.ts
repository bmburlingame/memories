export type AssetType = "photo" | "video";
export type AssetStatus = "processing" | "ready" | "needs_attention";
export type BackupStatus = "pending" | "replicated" | "unavailable";
export type EnrichStatus = "disabled" | "pending" | "ready" | "failed" | "skipped";

export interface ScanLabel {
  name: string;
  confidence: number;
  parents?: string[];
}

export interface ScanText {
  text: string;
  confidence: number;
}

export interface ScanResult {
  status: EnrichStatus;
  source?: "rekognition" | "local-dev";
  scannedAt?: string;
  labels: ScanLabel[];
  objects: ScanLabel[];
  text: ScanText[];
  error?: string;
  note?: string;
}

export interface Gps {
  lat: number;
  lon: number;
}

export interface AssetFace {
  id: string;
  /** Position within the photo, as fractions of its width and height. */
  box: { left: number; top: number; width: number; height: number };
  confidence: number;
  personId: string;
}

export interface Person {
  id: string;
  /** Empty until someone names them. */
  name: string;
}

/** A file this phone has already uploaded. */
export interface DeviceUpload {
  fileName: string;
  takenAt: number | null;
}

export interface AssetView {
  id: string;
  type: AssetType;
  capturedAt: string;
  uploadedAt: string;
  capturedAtSource?: "metadata" | "upload";
  durationSec: number | null;
  status: AssetStatus;
  deletedAt: string | null;
  byteSize: number;
  fileName: string;
  backupStatus: BackupStatus;
  favorite?: boolean;
  folderId?: string;
  width?: number | null;
  height?: number | null;
  gps?: Gps | null;
  enrichStatus?: EnrichStatus;
  scan?: ScanResult | null;
  faces?: AssetFace[] | null;
  searchText?: string;
  hasDuplicates?: boolean;
  duplicateCount?: number;
  duplicateOf?: string | null;
  canonicalId?: string;
  thumbUrl: string | null;
  previewUrl: string | null;
  proxyUrl: string | null;
  posterUrl: string | null;
  originalUrl?: string;
  signedThumbUrl?: string | null;
  signedPreviewUrl?: string | null;
  signedProxyUrl?: string | null;
  signedPosterUrl?: string | null;
}

export interface TimelinePage {
  items: AssetView[];
  cursor: string | null;
}

export interface Folder {
  id: string;
  name: string;
}

export function mediaUrl(asset: AssetView, kind: "thumb" | "preview" | "proxy" | "poster"): string | null {
  if (kind === "thumb") return asset.signedThumbUrl ?? null;
  if (kind === "preview") return asset.signedPreviewUrl ?? null;
  if (kind === "proxy") return asset.signedProxyUrl ?? null;
  return asset.signedPosterUrl ?? null;
}

export function tileStillUrl(asset: AssetView): string | null {
  return mediaUrl(asset, "thumb") ?? (asset.type === "video" ? mediaUrl(asset, "poster") : null);
}

export function tilePlaceholderLabel(asset: AssetView, imageFailed = false): string | null {
  if (asset.status === "needs_attention") return "Needs attention";
  if (asset.status !== "ready") return "Processing";
  if (asset.type === "video" && mediaUrl(asset, "proxy")) return null;
  if (imageFailed || !tileStillUrl(asset)) return "Preview unavailable";
  return null;
}

export function downloadUrl(asset: AssetView): string | null {
  return asset.originalUrl
    ?? mediaUrl(asset, asset.type === "video" ? "proxy" : "preview")
    ?? mediaUrl(asset, "thumb");
}

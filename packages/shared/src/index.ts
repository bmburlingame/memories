import type { AssetFace } from "./people.js";

export * from "./people.js";

export const PAGE_SIZE = 60;
export const UNFILED_FOLDER_ID = "UNFILED";
export const PART_SIZE_BYTES = 8 * 1024 * 1024;

export type AssetType = "photo" | "video";
export type AssetStatus = "processing" | "ready" | "needs_attention";
export type BackupStatus = "pending" | "replicated" | "unavailable";
export type EnrichStatus = "disabled" | "pending" | "ready" | "failed" | "skipped";
export type ScanSource = "rekognition" | "local-dev";
export type TimelineSort = "captured" | "uploaded";
export type SortOrder = "asc" | "desc";
export type ListingScope = "LIVE" | "TRASH";
export type CapturedAtSource = "metadata" | "upload";

export interface Gps {
  lat: number;
  lon: number;
}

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
  source?: ScanSource;
  scannedAt?: string;
  labels: ScanLabel[];
  objects: ScanLabel[];
  text: ScanText[];
  error?: string;
  note?: string;
}

export interface Asset {
  id: string;
  type: AssetType;
  originalKey: string;
  sha256: string;
  capturedAt: string;
  uploadedAt: string;
  capturedAtSource: CapturedAtSource;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  gps: Gps | null;
  status: AssetStatus;
  deletedAt: string | null;
  folderId: string;
  byteSize: number;
  fileName: string;
  contentType: string;
  ext: string;
  backupStatus: BackupStatus;
  enrichStatus: EnrichStatus;
  favorite: boolean;
  scan: ScanResult | null;
  /** Null until the asset has been checked for faces. */
  faces: AssetFace[] | null;
  searchText: string;
  perceptualHash: string | null;
  canonicalId: string;
  duplicateOf: string | null;
  hasDuplicates: boolean;
  duplicateCount: number;
  hiddenFromLibrary: boolean;
}

export interface Folder {
  id: string;
  name: string;
}

export interface AssetView extends Asset {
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

export interface UploadSession {
  id: string;
  assetId: string;
  sha256: string;
  originalKey: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  ext: string;
  type: AssetType;
  uploadId: string;
  partSize: number;
  createdAt: string;
}

export function originalKey(assetId: string, ext: string, uploadedAt: Date): string {
  const yyyy = String(uploadedAt.getUTCFullYear());
  const mm = String(uploadedAt.getUTCMonth() + 1).padStart(2, "0");
  const safeExt = ext.replace(/^\./, "").toLowerCase();
  return `originals/${yyyy}/${mm}/${assetId}.${safeExt}`;
}

export function assetIdFromOriginalKey(key: string): string | null {
  const match = /^originals\/\d{4}\/\d{2}\/([A-Za-z0-9_-]+)\.[A-Za-z0-9]+$/.exec(key);
  return match?.[1] ?? null;
}

export function derivedKeys(assetId: string) {
  return {
    thumb: `derived/${assetId}/thumb.webp`,
    preview: `derived/${assetId}/preview.webp`,
    proxy: `derived/${assetId}/proxy.mp4`,
    poster: `derived/${assetId}/poster.jpg`,
  };
}

export function listingPartition(scope: ListingScope, type?: AssetType | "" | null): string {
  if (!type) return `${scope}#ALL`;
  return `${scope}#${type}`;
}

function toBase64Url(json: string): string {
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(cursor: string): string {
  const padded = cursor.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((cursor.length + 3) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeCursor(key: Record<string, unknown> | undefined): string | null {
  if (!key) return null;
  return toBase64Url(JSON.stringify(key));
}

export function decodeCursor(cursor: string | undefined | null): Record<string, unknown> | undefined {
  if (!cursor) return undefined;
  return JSON.parse(fromBase64Url(cursor)) as Record<string, unknown>;
}

export function emptyScan(status: EnrichStatus = "pending"): ScanResult {
  return { status, labels: [], objects: [], text: [] };
}

export function scanSearchText(scan: ScanResult | null | undefined, fileName = "", names: string[] = []): string {
  const parts = [fileName, ...names];
  if (scan) {
    for (const label of scan.labels) parts.push(label.name);
    for (const object of scan.objects) parts.push(object.name);
    for (const line of scan.text) parts.push(line.text);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
}

export function isHiddenDuplicate(asset: Pick<Asset, "duplicateOf" | "hiddenFromLibrary" | "deletedAt">): boolean {
  return Boolean(asset.hiddenFromLibrary || asset.duplicateOf) && !asset.deletedAt;
}

export function mediaTypeFromContent(contentType: string, fileName: string): AssetType {
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("image/")) return "photo";
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (["mp4", "mov", "m4v", "webm", "avi"].includes(ext)) return "video";
  return "photo";
}

export function extensionOf(fileName: string, contentType: string): string {
  const fromName = fileName.split(".").pop()?.toLowerCase();
  if (fromName && fromName !== fileName.toLowerCase()) return fromName;
  if (contentType === "image/jpeg") return "jpg";
  if (contentType === "image/png") return "png";
  if (contentType === "image/heic" || contentType === "image/heif") return "heic";
  if (contentType === "image/webp") return "webp";
  if (contentType === "video/quicktime") return "mov";
  if (contentType === "video/mp4") return "mp4";
  return "bin";
}

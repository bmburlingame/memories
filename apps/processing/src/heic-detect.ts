import type { Asset } from "@photovault/shared";

const HEIC_BRANDS = new Set(["heic", "heix", "heif", "mif1", "msf1", "heim", "heis"]);

export function isHeicAsset(asset: Pick<Asset, "contentType" | "ext" | "fileName">, bytes?: Buffer): boolean {
  const contentType = asset.contentType.toLowerCase();
  if (contentType === "image/heic" || contentType === "image/heif") return true;
  const ext = asset.ext.toLowerCase();
  if (ext === "heic" || ext === "heif") return true;
  const fileName = asset.fileName.toLowerCase();
  if (fileName.endsWith(".heic") || fileName.endsWith(".heif")) return true;
  return bytes ? isHeicBuffer(bytes) : false;
}

export function isHeicBuffer(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  if (bytes.toString("ascii", 4, 8) !== "ftyp") return false;
  return HEIC_BRANDS.has(bytes.toString("ascii", 8, 12).toLowerCase());
}

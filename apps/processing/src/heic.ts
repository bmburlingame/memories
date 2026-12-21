import convert from "heic-convert";
import type { Asset } from "@photovault/shared";
import { isHeicAsset } from "./heic-detect.js";

export { isHeicAsset, isHeicBuffer } from "./heic-detect.js";

export async function decodePhotoBytes(asset: Asset, bytes: Buffer): Promise<Buffer> {
  if (!isHeicAsset(asset, bytes)) return bytes;
  const jpeg = await convert({ buffer: bytes, format: "JPEG", quality: 0.92 });
  return Buffer.from(jpeg);
}

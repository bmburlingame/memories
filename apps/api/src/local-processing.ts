import { derivedKeys, emptyScan, scanSearchText, type Asset, type PeopleStore, type ScanLabel, type ScanResult } from "@photovault/shared";
import sharp from "sharp";
import type { Catalog } from "./catalog.js";
import { attachPerceptualDuplicate } from "./duplicates.js";
import { localDevFaces } from "./local-faces.js";
import type { MemoryObjectStore } from "./s3.js";

function label(name: string, confidence: number): ScanLabel {
  return { name, confidence };
}

async function localDevScan(asset: Asset, bytes: Buffer | null): Promise<ScanResult> {
  const labels: ScanLabel[] = [label(asset.type === "video" ? "Video" : "Photo", 99)];
  const objects: ScanLabel[] = [];
  const text = asset.fileName
    .replace(/\.[^.]+$/, "")
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length >= 3)
    .slice(0, 6)
    .map((part) => ({ text: part, confidence: 60 }));

  if (bytes && asset.type === "photo") {
    try {
      const image = sharp(bytes, { failOn: "none" }).rotate();
      const meta = await image.metadata();
      const stats = await image.stats();
      const width = meta.width ?? 0;
      const height = meta.height ?? 0;
      if (width && height) {
        if (width > height * 1.15) labels.push(label("Landscape", 80));
        else if (height > width * 1.15) labels.push(label("Portrait", 80));
        else labels.push(label("Square", 70));
      }
      const channels = stats.channels.slice(0, 3);
      const avg = channels.reduce((sum, channel) => sum + channel.mean, 0) / Math.max(channels.length, 1);
      if (avg >= 170) labels.push(label("Bright", 72));
      else if (avg <= 70) labels.push(label("Dark", 72));
      objects.push(label("Image", 90));
    } catch {
      labels.push(label("Unreadable image", 40));
    }
  }

  return {
    ...emptyScan("ready"),
    status: "ready",
    source: "local-dev",
    scannedAt: new Date().toISOString(),
    labels,
    objects,
    text,
    note: "Local development scan. Amazon Rekognition was not used.",
  };
}

async function differenceHash(bytes: Buffer): Promise<string> {
  const { data, info } = await sharp(bytes, { failOn: "none" })
    .rotate()
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let bits = "";
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width - 1; x += 1) {
      const left = data[y * info.width + x] ?? 0;
      const right = data[y * info.width + x + 1] ?? 0;
      bits += left < right ? "1" : "0";
    }
  }
  return BigInt(`0b${bits || "0"}`).toString(16).padStart(16, "0");
}

export async function processLocalAsset(catalog: Catalog, store: MemoryObjectStore, assetId: string, people?: PeopleStore): Promise<Asset | null> {
  const asset = await catalog.getAsset(assetId);
  if (!asset) return null;
  const original = await store.getBytes(asset.originalKey);
  const keys = derivedKeys(assetId);
  let width = asset.width;
  let height = asset.height;
  let perceptualHash = asset.perceptualHash;
  let scanBytes = original;

  if (asset.type === "photo" && original?.length) {
    try {
      const image = sharp(original, { failOn: "none" }).rotate();
      const meta = await image.metadata();
      width = meta.width ?? width;
      height = meta.height ?? height;
      const thumb = await image.clone().resize({ width: 400, height: 400, fit: "inside" }).webp({ quality: 72 }).toBuffer();
      const preview = await image.clone().resize({ width: 1600, height: 1600, fit: "inside" }).webp({ quality: 82 }).toBuffer();
      await store.putBytes(keys.thumb, thumb, "image/webp");
      await store.putBytes(keys.preview, preview, "image/webp");
      perceptualHash = await differenceHash(original);
      scanBytes = original;
    } catch {
      await store.putBytes(keys.thumb, original, asset.contentType);
      await store.putBytes(keys.preview, original, asset.contentType);
    }
  } else if (original?.length) {
    await store.putBytes(keys.poster, original, asset.contentType);
    await store.putBytes(keys.thumb, original, asset.contentType);
  }

  const scan = await localDevScan({ ...asset, width, height }, scanBytes);
  let updated: Asset = {
    ...asset,
    width,
    height,
    perceptualHash,
    status: "ready",
    scan,
    enrichStatus: scan.status,
    searchText: scanSearchText(scan, asset.fileName),
  };
  if (people) {
    const faces = asset.faces ?? (await people.recognize(localDevFaces(assetId, asset.fileName), assetId));
    updated = { ...updated, faces, searchText: await people.searchText(updated, faces) };
  }
  await catalog.putAsset(updated);
  updated = await attachPerceptualDuplicate(catalog, updated);
  return updated;
}

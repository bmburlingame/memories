import sharp from "sharp";
import { emptyScan, type Asset, type ScanLabel, type ScanResult } from "@photovault/shared";

function label(name: string, confidence: number): ScanLabel {
  return { name, confidence };
}

export async function localDevScan(asset: Asset, bytes: Buffer | null): Promise<ScanResult> {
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
      const width = meta.width ?? asset.width ?? 0;
      const height = meta.height ?? asset.height ?? 0;
      if (width && height) {
        if (width > height * 1.15) labels.push(label("Landscape", 80));
        else if (height > width * 1.15) labels.push(label("Portrait", 80));
        else labels.push(label("Square", 70));
      }
      const channels = stats.channels.slice(0, 3);
      const avg = channels.reduce((sum, channel) => sum + channel.mean, 0) / Math.max(channels.length, 1);
      if (avg >= 170) labels.push(label("Bright", 72));
      else if (avg <= 70) labels.push(label("Dark", 72));
      const [r, g, b] = channels.map((channel) => channel.mean);
      if (g > r + 12 && g > b + 12) labels.push(label("Green", 68));
      if (b > r + 12 && b > g + 8) labels.push(label("Blue", 68));
      if (r > g + 12 && r > b + 12) labels.push(label("Warm tones", 68));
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

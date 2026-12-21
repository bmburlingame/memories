import exifr from "exifr";
import type { Asset, Gps } from "@photovault/shared";
import { isHeicAsset } from "./heic-detect.js";

export interface CaptureMetadata {
  capturedAt: string | null;
  gps: Gps | null;
  durationSec: number | null;
}

interface Box {
  type: string;
  start: number;
  header: number;
  size: number;
  content: number;
  end: number;
}

const QT_EPOCH_MS = Date.UTC(1904, 0, 1);

export async function readCaptureMetadata(asset: Asset, bytes: Buffer): Promise<CaptureMetadata> {
  if (asset.type === "video") return readVideoMetadata(bytes);
  return readPhotoMetadata(asset, bytes);
}

async function readPhotoMetadata(asset: Asset, bytes: Buffer): Promise<CaptureMetadata> {
  const parsed = (await parseExif(bytes)) ?? (isHeicAsset(asset, bytes) ? await parseExif(extractHeifExifTiff(bytes)) : null);
  return {
    capturedAt: parsed ? capturedAtFromExif(parsed) : null,
    gps: gpsFromExif(parsed),
    durationSec: null,
  };
}

function readVideoMetadata(bytes: Buffer): CaptureMetadata {
  return {
    capturedAt: quickTimeCreatedAt(bytes),
    gps: null,
    durationSec: quickTimeDurationSec(bytes),
  };
}

async function parseExif(bytes: Buffer | null): Promise<Record<string, unknown> | null> {
  if (!bytes || bytes.length < 8) return null;
  try {
    const parsed = await exifr.parse(bytes, {
      gps: true,
      reviveValues: false,
      translateValues: false,
      sanitize: true,
    });
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function extractHeifExifTiff(bytes: Buffer): Buffer | null {
  const meta = findBox(readBoxes(bytes, 0, bytes.length), "meta");
  if (!meta) return null;
  const children = readBoxes(bytes, fullBoxContent(bytes, meta), meta.end);
  const iinf = findBox(children, "iinf");
  const iloc = findBox(children, "iloc");
  if (!iinf || !iloc) return null;
  const exifId = findExifItemId(bytes, iinf);
  if (exifId == null) return null;
  const extent = findIlocExtent(bytes, iloc, children, exifId);
  if (!extent || extent.offset < 0 || extent.offset + extent.length > bytes.length) return null;
  const payload = bytes.subarray(extent.offset, extent.offset + extent.length);
  if (payload.length < 8) return null;
  const tiffOffset = 4 + payload.readUInt32BE(0);
  if (tiffOffset < 4 || tiffOffset >= payload.length) return null;
  const tiff = payload.subarray(tiffOffset);
  const magic = tiff.subarray(0, 2).toString("ascii");
  if (magic !== "II" && magic !== "MM") return null;
  return Buffer.from(tiff);
}

function capturedAtFromExif(exif: Record<string, unknown>): string | null {
  const raw = firstString(exif.DateTimeOriginal, exif.CreateDate, exif.DateTimeDigitized, exif.ModifyDate);
  if (!raw) return null;
  const offset = firstString(exif.OffsetTimeOriginal, exif.OffsetTimeDigitized, exif.OffsetTime);
  const subsec = firstString(exif.SubSecTimeOriginal, exif.SubSecTimeDigitized, exif.SubSecTime);
  return exifDateToIso(raw, offset, subsec);
}

function gpsFromExif(exif: Record<string, unknown> | null): Gps | null {
  if (!exif) return null;
  if (typeof exif.latitude === "number" && typeof exif.longitude === "number") {
    return { lat: exif.latitude, lon: exif.longitude };
  }
  return null;
}

export function exifDateToIso(value: string, offset?: string | null, subsec?: string | null): string | null {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!match) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const millis = subsecMillis(subsec);
  const stamp = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${millis}`;
  const zone = normalizeOffset(offset) ?? "Z";
  const parsed = new Date(`${stamp}${zone}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function quickTimeCreatedAt(bytes: Buffer): string | null {
  const apple = appleCreationDate(bytes);
  if (apple) return apple;
  const mvhd = findNestedBox(bytes, ["moov", "mvhd"]);
  if (!mvhd) return null;
  const version = bytes[mvhd.content];
  const created = version === 1 ? Number(bytes.readBigUInt64BE(mvhd.content + 4)) : bytes.readUInt32BE(mvhd.content + 4);
  if (!created) return null;
  return new Date(QT_EPOCH_MS + created * 1000).toISOString();
}

function quickTimeDurationSec(bytes: Buffer): number | null {
  const mvhd = findNestedBox(bytes, ["moov", "mvhd"]);
  if (!mvhd) return null;
  const version = bytes[mvhd.content];
  const timescale = version === 1 ? bytes.readUInt32BE(mvhd.content + 20) : bytes.readUInt32BE(mvhd.content + 12);
  const duration = version === 1 ? Number(bytes.readBigUInt64BE(mvhd.content + 24)) : bytes.readUInt32BE(mvhd.content + 16);
  if (!timescale || !duration) return null;
  return duration / timescale;
}

function appleCreationDate(bytes: Buffer): string | null {
  const needle = Buffer.from("com.apple.quicktime.creationdate");
  const keyAt = bytes.indexOf(needle);
  if (keyAt < 0) return null;
  const window = bytes.subarray(keyAt, Math.min(bytes.length, keyAt + 160)).toString("utf8");
  const match = window.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})?/);
  if (!match) return null;
  const zone = match[2] ? normalizeOffset(match[2]) ?? match[2] : "Z";
  const parsed = new Date(`${match[1]}${zone === "Z" || zone.includes(":") ? zone : insertOffsetColon(zone)}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function findExifItemId(bytes: Buffer, iinf: Box): number | null {
  const version = bytes[iinf.content];
  let offset = iinf.content + 4;
  const count = version === 2 ? bytes.readUInt32BE(offset) : bytes.readUInt16BE(offset);
  offset += version === 2 ? 4 : 2;
  for (const infe of readBoxes(bytes, offset, iinf.end)) {
    if (infe.type !== "infe") continue;
    const infeVersion = bytes[infe.content];
    let cursor = infe.content + 4;
    if (infeVersion < 2) continue;
    const id = infeVersion === 3 ? bytes.readUInt32BE(cursor) : bytes.readUInt16BE(cursor);
    cursor += infeVersion === 3 ? 4 : 2;
    cursor += 2;
    if (bytes.toString("ascii", cursor, cursor + 4) === "Exif") return id;
    if (count && infe.end >= iinf.end) break;
  }
  return null;
}

function findIlocExtent(
  bytes: Buffer,
  iloc: Box,
  metaChildren: Box[],
  itemId: number,
): { offset: number; length: number } | null {
  const version = bytes[iloc.content];
  let cursor = iloc.content + 4;
  const offsetSize = bytes[cursor] >> 4;
  const lengthSize = bytes[cursor] & 0x0f;
  cursor += 1;
  const baseOffsetSize = bytes[cursor] >> 4;
  const indexSize = version === 1 || version === 2 ? bytes[cursor] & 0x0f : 0;
  cursor += 1;
  const itemCount = version === 2 ? bytes.readUInt32BE(cursor) : bytes.readUInt16BE(cursor);
  cursor += version === 2 ? 4 : 2;
  const idat = findBox(metaChildren, "idat");

  for (let i = 0; i < itemCount; i += 1) {
    const id = version === 2 ? readNumber(bytes, cursor, 4) : readNumber(bytes, cursor, 2);
    cursor += version === 2 ? 4 : 2;
    let construction = 0;
    if (version === 1 || version === 2) {
      construction = bytes.readUInt16BE(cursor) & 0x0f;
      cursor += 2;
    }
    cursor += 2;
    const base = readNumber(bytes, cursor, baseOffsetSize);
    cursor += baseOffsetSize;
    const extents = bytes.readUInt16BE(cursor);
    cursor += 2;
    for (let extent = 0; extent < extents; extent += 1) {
      if ((version === 1 || version === 2) && indexSize) cursor += indexSize;
      const relative = readNumber(bytes, cursor, offsetSize);
      cursor += offsetSize;
      const length = readNumber(bytes, cursor, lengthSize);
      cursor += lengthSize;
      if (id !== itemId) continue;
      const origin = construction === 1 && idat ? idat.content : 0;
      return { offset: origin + base + relative, length };
    }
  }
  return null;
}

function findNestedBox(bytes: Buffer, path: string[]): Box | null {
  let boxes = readBoxes(bytes, 0, bytes.length);
  let current: Box | null = null;
  for (const type of path) {
    current = findBox(boxes, type) ?? null;
    if (!current) return null;
    boxes = readBoxes(bytes, current.content, current.end);
  }
  return current;
}

function readBoxes(bytes: Buffer, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      size = Number(bytes.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    boxes.push({ type, start: offset, header, size, content: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function findBox(boxes: Box[], type: string): Box | undefined {
  return boxes.find((box) => box.type === type);
}

function fullBoxContent(_bytes: Buffer, box: Box): number {
  return box.content + 4;
}

function readNumber(bytes: Buffer, offset: number, size: number): number {
  if (size === 0) return 0;
  if (size === 2) return bytes.readUInt16BE(offset);
  if (size === 4) return bytes.readUInt32BE(offset);
  if (size === 8) return Number(bytes.readBigUInt64BE(offset));
  throw new Error(`Unsupported integer size ${size}`);
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function subsecMillis(subsec?: string | null): string {
  if (!subsec) return "000";
  const digits = subsec.replace(/\D/g, "").slice(0, 3);
  return digits.padEnd(3, "0");
}

function normalizeOffset(offset?: string | null): string | null {
  if (!offset) return null;
  const trimmed = offset.trim();
  if (trimmed === "Z") return "Z";
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  return match ? `${match[1]}${match[2]}:${match[3]}` : null;
}

function insertOffsetColon(offset: string): string {
  return offset.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
}

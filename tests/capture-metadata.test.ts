import { describe, expect, it } from "vitest";
import sharp from "sharp";
import type { Asset } from "../packages/shared/src/index.ts";
import {
  exifDateToIso,
  extractHeifExifTiff,
  readCaptureMetadata,
} from "../apps/processing/src/capture-metadata.ts";
import { listingRows } from "../apps/api/src/catalog.ts";

function photoAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "photo-1",
    type: "photo",
    originalKey: "originals/2026/12/photo-1.heic",
    sha256: "a".repeat(64),
    capturedAt: "2026-12-20T02:23:26.638Z",
    uploadedAt: "2026-12-20T02:23:26.638Z",
    capturedAtSource: "upload",
    width: null,
    height: null,
    durationSec: null,
    gps: null,
    status: "processing",
    deletedAt: null,
    folderId: "UNFILED",
    byteSize: 100,
    fileName: "IMG_5402.HEIC",
    contentType: "image/heic",
    ext: "heic",
    backupStatus: "pending",
    enrichStatus: "disabled",
    favorite: false,
    scan: null,
    searchText: "img_5402.heic",
    perceptualHash: null,
    canonicalId: "photo-1",
    duplicateOf: null,
    hasDuplicates: false,
    duplicateCount: 0,
    hiddenFromLibrary: false,
    ...overrides,
  };
}

function box(type: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(8 + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, 4, "ascii");
  payload.copy(out, 8);
  return out;
}

function fullBox(type: string, version: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = version;
  return box(type, Buffer.concat([head, payload]));
}

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
}

function buildExifTiff(): Buffer {
  const date = Buffer.from("2026:12:14 08:01:31\0", "ascii");
  const offset = Buffer.from("-06:00\0", "ascii");
  const ifd0Count = 1;
  const ifd0Size = 2 + 12 * ifd0Count + 4;
  const exifCount = 2;
  const exifSize = 2 + 12 * exifCount + 4;
  const tiff = Buffer.alloc(8 + ifd0Size + exifSize + date.length + offset.length);
  tiff.write("MM", 0, "ascii");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);

  let cursor = 8;
  tiff.writeUInt16BE(ifd0Count, cursor);
  cursor += 2;
  tiff.writeUInt16BE(0x8769, cursor);
  tiff.writeUInt16BE(4, cursor + 2);
  tiff.writeUInt32BE(1, cursor + 4);
  tiff.writeUInt32BE(8 + ifd0Size, cursor + 8);
  cursor += 12;
  tiff.writeUInt32BE(0, cursor);
  cursor += 4;

  const dateAt = 8 + ifd0Size + exifSize;
  const offsetAt = dateAt + date.length;
  tiff.writeUInt16BE(exifCount, cursor);
  cursor += 2;
  tiff.writeUInt16BE(0x9003, cursor);
  tiff.writeUInt16BE(2, cursor + 2);
  tiff.writeUInt32BE(date.length, cursor + 4);
  tiff.writeUInt32BE(dateAt, cursor + 8);
  cursor += 12;
  tiff.writeUInt16BE(0x9011, cursor);
  tiff.writeUInt16BE(2, cursor + 2);
  tiff.writeUInt32BE(offset.length, cursor + 4);
  tiff.writeUInt32BE(offsetAt, cursor + 8);
  cursor += 12;
  tiff.writeUInt32BE(0, cursor);
  date.copy(tiff, dateAt);
  offset.copy(tiff, offsetAt);
  return tiff;
}

function buildHeicWithExif(): Buffer {
  const ftypPayload = Buffer.alloc(44);
  ftypPayload.write("heic", 0, "ascii");
  ftypPayload.writeUInt32BE(0, 4);
  const brands = ["mif1", "MiHB", "MiHA", "heix", "MiHE", "MiPr", "miaf", "heic", "tmap"];
  brands.forEach((brand, index) => ftypPayload.write(brand, 8 + index * 4, "ascii"));
  const ftyp = box("ftyp", ftypPayload);
  expect(ftyp.length).toBe(52);

  const tiff = buildExifTiff();
  const exifPayload = Buffer.concat([u32(6), Buffer.from("Exif\0\0", "ascii"), tiff]);
  const infe = fullBox(
    "infe",
    2,
    Buffer.concat([u16(1), u16(0), Buffer.from("Exif", "ascii"), Buffer.from("Exif\0", "ascii")]),
  );
  const iinf = fullBox("iinf", 0, Buffer.concat([u16(1), infe]));
  const ilocPlaceholder = fullBox(
    "iloc",
    0,
    Buffer.concat([
      Buffer.from([0x44, 0x00]),
      u16(1),
      u16(1),
      u16(0),
      u16(1),
      u32(0),
      u32(exifPayload.length),
    ]),
  );
  const meta = fullBox("meta", 0, Buffer.concat([iinf, ilocPlaceholder]));
  const mdat = box("mdat", exifPayload);
  const file = Buffer.concat([ftyp, meta, mdat]);
  const exifAt = ftyp.length + meta.length + 8;
  const iloc = ftyp.length + meta.length - ilocPlaceholder.length;
  const extentOffsetAt = iloc + 8 + 4 + 2 + 2 + 2 + 2 + 2;
  file.writeUInt32BE(exifAt, extentOffsetAt);
  return file;
}

function buildMp4(createdUnixSeconds: number): Buffer {
  const qt = createdUnixSeconds + 2082844800;
  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload.writeUInt32BE(qt, 0);
  mvhdPayload.writeUInt32BE(qt, 4);
  mvhdPayload.writeUInt32BE(1000, 8);
  mvhdPayload.writeUInt32BE(2500, 12);
  const moov = box("moov", fullBox("mvhd", 0, mvhdPayload));
  const ftyp = box("ftyp", Buffer.concat([Buffer.from("isom", "ascii"), u32(0), Buffer.from("isom", "ascii")]));
  return Buffer.concat([ftyp, moov]);
}

describe("capture metadata", () => {
  it("converts EXIF local time with offset into UTC", () => {
    expect(exifDateToIso("2026:12:14 08:01:31", "-06:00", "883")).toBe("2026-12-14T14:01:31.883Z");
  });

  it("reads DateTimeOriginal from a JPEG", async () => {
    const jpeg = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#cc8844" },
    })
      .jpeg()
      .withMetadata({
        exif: {
          IFD0: { Make: "Apple" },
          IFD2: { DateTimeOriginal: "2026:12:14 08:01:31", OffsetTimeOriginal: "-06:00" },
        },
      })
      .toBuffer();
    const result = await readCaptureMetadata(photoAsset({ contentType: "image/jpeg", ext: "jpg", fileName: "photo.jpg" }), jpeg);
    expect(result.capturedAt).toBe("2026-12-14T14:01:31.000Z");
  });

  it("reads EXIF from a HEIC whose ftyp box is longer than 50 bytes", async () => {
    const heic = buildHeicWithExif();
    expect(extractHeifExifTiff(heic)?.subarray(0, 2).toString("ascii")).toBe("MM");
    const result = await readCaptureMetadata(photoAsset(), heic);
    expect(result.capturedAt).toBe("2026-12-14T14:01:31.000Z");
  });

  it("reads a QuickTime creation time from mvhd", async () => {
    const created = Math.floor(Date.parse("2026-12-14T14:01:31.000Z") / 1000);
    const result = await readCaptureMetadata(
      photoAsset({ type: "video", contentType: "video/mp4", ext: "mp4", fileName: "clip.mp4" }),
      buildMp4(created),
    );
    expect(result.capturedAt).toBe("2026-12-14T14:01:31.000Z");
    expect(result.durationSec).toBe(2.5);
  });

  it("rewrites captured listing keys when capture date changes", () => {
    const uploaded = listingRows(photoAsset());
    const captured = listingRows(photoAsset({ capturedAt: "2026-12-14T14:01:31.883Z", capturedAtSource: "metadata" }));
    expect(uploaded[0]?.gsi1sk).toBe("2026-12-20T02:23:26.638Z#photo-1");
    expect(captured[0]?.gsi1sk).toBe("2026-12-14T14:01:31.883Z#photo-1");
    expect(captured[0]?.gsi2sk).toBe("2026-12-20T02:23:26.638Z#photo-1");
  });
});

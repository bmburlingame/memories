import { describe, expect, it } from "vitest";
import { isHeicAsset, isHeicBuffer } from "../apps/processing/src/heic-detect.ts";

describe("HEIC detection", () => {
  it("recognizes iPhone HEIC metadata and ftyp brands", () => {
    expect(isHeicAsset({ contentType: "image/heic", ext: "heic", fileName: "IMG_5402.HEIC" })).toBe(true);
    expect(isHeicAsset({ contentType: "image/jpeg", ext: "jpg", fileName: "photo.jpg" })).toBe(false);

    const header = Buffer.alloc(12);
    header.write("ftyp", 4, "ascii");
    header.write("heic", 8, "ascii");
    expect(isHeicBuffer(header)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { scanSearchText } from "../packages/shared/src/index.ts";
import { VaultApp } from "../apps/api/src/app.ts";
import { newAsset } from "../apps/api/src/catalog.ts";
import { processLocalAsset } from "../apps/api/src/local-processing.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";
import { localDevScan } from "../apps/processing/src/local-scan.ts";
import { differenceHash } from "../apps/processing/src/perceptual-hash.ts";

describe("scan metadata", () => {
  it("builds searchable text from labels, objects, and detected text", () => {
    expect(
      scanSearchText(
        {
          status: "ready",
          labels: [{ name: "Beach", confidence: 98 }],
          objects: [{ name: "Umbrella", confidence: 91 }],
          text: [{ text: "BOARDWALK", confidence: 88 }],
        },
        "IMG_9.jpg",
      ),
    ).toContain("beach");
  });

  it("stores a labeled local scan and returns it on the asset", async () => {
    const catalog = new MemoryCatalog();
    const store = new MemoryObjectStore();
    const jpeg = await sharp({
      create: { width: 32, height: 16, channels: 3, background: "#336699" },
    }).jpeg().toBuffer();
    const asset = newAsset({
      id: "scan-1",
      type: "photo",
      originalKey: "originals/2026/12/scan-1.jpg",
      sha256: "c".repeat(64),
      capturedAt: "2026-12-19T12:00:00.000Z",
      uploadedAt: "2026-12-19T12:00:00.000Z",
      byteSize: jpeg.length,
      fileName: "harbor.jpg",
      contentType: "image/jpeg",
      ext: "jpg",
    });
    await store.putBytes(asset.originalKey, jpeg, "image/jpeg");
    await catalog.putAsset(asset);
    const processed = await processLocalAsset(catalog, store, asset.id);
    expect(processed?.status).toBe("ready");
    expect(processed?.enrichStatus).toBe("ready");
    expect(processed?.scan?.source).toBe("local-dev");
    expect(processed?.scan?.note).toMatch(/Rekognition was not used/);
    expect(processed?.scan?.labels.some((label) => label.name === "Landscape")).toBe(true);
    expect(processed?.searchText).toContain("landscape");

    const vault = new VaultApp(catalog, store, {
      mediaBaseUrl: "",
      cookieDomain: "",
      keyPairId: "",
      privateKeyPem: "",
    });
    const detail = await vault.handle({
      method: "GET",
      path: "/api/assets/scan-1",
      query: {},
      body: {},
    });
    expect((detail.body as { asset: { scan: { labels: { name: string }[] } } }).asset.scan.labels.length).toBeGreaterThan(0);

    const search = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { q: "landscape" },
      body: {},
    });
    expect((search.body as { items: { id: string }[] }).items.map((item) => item.id)).toContain("scan-1");
  });

  it("computes a stable perceptual hash for the same image", async () => {
    const jpeg = await sharp({
      create: { width: 24, height: 24, channels: 3, background: "#aa5500" },
    }).jpeg().toBuffer();
    const first = await differenceHash(jpeg);
    const second = await differenceHash(jpeg);
    expect(first).toBe(second);
    expect(first).toHaveLength(16);
    const scan = await localDevScan(
      newAsset({
        id: "scan-2",
        type: "photo",
        originalKey: "originals/2026/12/scan-2.jpg",
        sha256: "d".repeat(64),
        capturedAt: "2026-12-19T12:00:00.000Z",
        uploadedAt: "2026-12-19T12:00:00.000Z",
        byteSize: jpeg.length,
        fileName: "square.jpg",
        contentType: "image/jpeg",
        ext: "jpg",
      }),
      jpeg,
    );
    expect(scan.source).toBe("local-dev");
  });
});

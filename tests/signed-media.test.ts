import { describe, expect, it } from "vitest";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { newAsset } from "../apps/api/src/catalog.ts";
import { VaultApp } from "../apps/api/src/app.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";

describe("signed derived media", () => {
  it("returns signed thumb and preview URLs for a ready photo", async () => {
    const catalog = new MemoryCatalog();
    await catalog.putAsset(
      newAsset({
        id: "photo-1",
        type: "photo",
        originalKey: "originals/2026/12/photo-1.jpg",
        sha256: "a".repeat(64),
        capturedAt: "2026-12-19T12:00:00.000Z",
        uploadedAt: "2026-12-19T12:00:00.000Z",
        byteSize: 1200,
        fileName: "photo-1.jpg",
        contentType: "image/jpeg",
        ext: "jpg",
        status: "ready",
      }),
    );
    const vault = new VaultApp(catalog, new MemoryObjectStore(), {
      mediaBaseUrl: "https://media.example",
      cookieDomain: "",
      keyPairId: "",
      privateKeyPem: "",
    });

    const listed = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { sort: "captured", order: "desc" },
      body: {},
    });
    const item = (listed.body as { items: { signedThumbUrl: string; signedPreviewUrl: string; thumbUrl: string }[] }).items[0];
    expect(item.thumbUrl).toBe("https://media.example/derived/photo-1/thumb.webp");
    expect(item.signedThumbUrl).toBe("memory://derived/derived%2Fphoto-1%2Fthumb.webp");
    expect(item.signedPreviewUrl).toBe("memory://derived/derived%2Fphoto-1%2Fpreview.webp");
  });
});

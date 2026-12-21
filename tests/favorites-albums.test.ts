import { describe, expect, it } from "vitest";
import { VaultApp } from "../apps/api/src/app.ts";
import { newAsset } from "../apps/api/src/catalog.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";

async function seed() {
  const catalog = new MemoryCatalog();
  await catalog.ensureUnfiledFolder();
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
      width: 1200,
      height: 800,
      gps: { lat: 30.27, lon: -97.74 },
    }),
  );
  const vault = new VaultApp(catalog, new MemoryObjectStore(), {
    mediaBaseUrl: "",
    cookieDomain: "",
    keyPairId: "",
    privateKeyPem: "",
  });
  return { vault, catalog };
}

describe("favorites and albums", () => {
  it("marks a favorite, lists it, and files it in a new album without deleting the original", async () => {
    const { vault, catalog } = await seed();

    const favorited = await vault.handle({
      method: "POST",
      path: "/api/assets/photo-1/favorite",
      query: {},
      body: { favorite: true },
    });
    expect(favorited.status).toBe(200);
    expect((favorited.body as { asset: { favorite: boolean } }).asset.favorite).toBe(true);
    expect((favorited.body as { asset: { signedPreviewUrl: string | null } }).asset.signedPreviewUrl).toBe(
      "memory://derived/derived%2Fphoto-1%2Fpreview.webp",
    );

    const favorites = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { favorite: "true" },
      body: {},
    });
    expect((favorites.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual(["photo-1"]);

    const created = await vault.handle({
      method: "POST",
      path: "/api/folders",
      query: {},
      body: { name: "Trip" },
    });
    expect(created.status).toBe(200);
    const folderId = (created.body as { folder: { id: string } }).folder.id;

    const moved = await vault.handle({
      method: "POST",
      path: "/api/assets/photo-1/folder",
      query: {},
      body: { folderId },
    });
    expect((moved.body as { asset: { folderId: string; deletedAt: string | null } }).asset.folderId).toBe(folderId);
    expect((moved.body as { asset: { deletedAt: string | null } }).asset.deletedAt).toBeNull();
    expect((moved.body as { asset: { signedPreviewUrl: string | null } }).asset.signedPreviewUrl).toBe(
      "memory://derived/derived%2Fphoto-1%2Fpreview.webp",
    );

    const album = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { folderId },
      body: {},
    });
    expect((album.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual(["photo-1"]);

    const stored = await catalog.getAsset("photo-1");
    expect(stored?.originalKey).toBe("originals/2026/12/photo-1.jpg");
    expect(stored?.favorite).toBe(true);
  });
});

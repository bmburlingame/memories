import { describe, expect, it } from "vitest";
import { VaultApp } from "../apps/api/src/app.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";

async function seed() {
  const catalog = new MemoryCatalog();
  const store = new MemoryObjectStore();
  const vault = new VaultApp(catalog, store, {
    mediaBaseUrl: "",
    cookieDomain: "",
    keyPairId: "",
    privateKeyPem: "",
  });
  const hash = "b".repeat(64);
  const started = await vault.handle({
    method: "POST",
    path: "/api/uploads",
    query: {},
    body: { sha256: hash, fileName: "clip.mov", contentType: "video/quicktime", byteSize: 2048 },
  });
  const uploadId = (started.body as { uploadId: string; assetId: string }).uploadId;
  const assetId = (started.body as { assetId: string }).assetId;
  await vault.handle({
    method: "POST",
    path: `/api/uploads/${uploadId}/complete`,
    query: {},
    body: { parts: [{ partNumber: 1, etag: '"xyz"' }] },
  });
  return { vault, catalog, store, assetId };
}

describe("soft delete and restore", () => {
  it("hides the asset from the timeline, lists it in trash, and restores it without touching storage", async () => {
    const { vault, catalog, store, assetId } = await seed();
    const before = await catalog.getAsset(assetId);
    expect(before?.originalKey).toBeTruthy();
    expect(store.completed.has(before!.originalKey)).toBe(true);

    const deleted = await vault.handle({
      method: "POST",
      path: `/api/assets/${assetId}/delete`,
      query: {},
      body: {},
    });
    expect(deleted.status).toBe(200);
    expect((deleted.body as { asset: { deletedAt: string } }).asset.deletedAt).toBeTruthy();

    const timeline = await vault.handle({ method: "GET", path: "/api/assets", query: {}, body: {} });
    expect((timeline.body as { items: { id: string }[] }).items.map((item) => item.id)).not.toContain(assetId);

    const trash = await vault.handle({ method: "GET", path: "/api/trash", query: {}, body: {} });
    expect((trash.body as { items: { id: string }[] }).items.map((item) => item.id)).toContain(assetId);

    const afterDelete = await catalog.getAsset(assetId);
    expect(afterDelete?.originalKey).toBe(before?.originalKey);
    expect(store.completed.has(before!.originalKey)).toBe(true);

    const restored = await vault.handle({
      method: "POST",
      path: `/api/assets/${assetId}/restore`,
      query: {},
      body: {},
    });
    expect((restored.body as { asset: { deletedAt: string | null } }).asset.deletedAt).toBeNull();

    const timelineAgain = await vault.handle({ method: "GET", path: "/api/assets", query: {}, body: {} });
    expect((timelineAgain.body as { items: { id: string }[] }).items.map((item) => item.id)).toContain(assetId);
  });
});

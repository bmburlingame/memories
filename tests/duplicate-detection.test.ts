import { describe, expect, it } from "vitest";
import { VaultApp } from "../apps/api/src/app.ts";
import { newAsset } from "../apps/api/src/catalog.ts";
import { attachExactDuplicate } from "../apps/api/src/duplicates.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";

function app() {
  const catalog = new MemoryCatalog();
  const vault = new VaultApp(catalog, new MemoryObjectStore(), {
    mediaBaseUrl: "",
    cookieDomain: "",
    keyPairId: "",
    privateKeyPem: "",
  });
  return { vault, catalog };
}

const hash = "a".repeat(64);

async function upload(vault: VaultApp, fileName: string) {
  const started = await vault.handle({
    method: "POST",
    path: "/api/uploads",
    query: {},
    body: { sha256: hash, fileName, contentType: "image/heic", byteSize: 1200 },
  });
  expect(started.status).toBe(200);
  const uploadId = (started.body as { uploadId: string; assetId: string }).uploadId;
  const assetId = (started.body as { assetId: string }).assetId;
  const completed = await vault.handle({
    method: "POST",
    path: `/api/uploads/${uploadId}/complete`,
    query: {},
    body: { parts: [{ partNumber: 1, etag: '"abc"' }] },
  });
  return { started, completed, assetId };
}

/** Repeats are refused at upload, but two phones sending the same file at once can still store a second copy. */
async function storeCopy(catalog: MemoryCatalog, fileName: string) {
  const at = new Date().toISOString();
  const id = `copy-${fileName}`;
  return { assetId: id, stored: await attachExactDuplicate(catalog, newAsset({
    id, type: "photo", originalKey: `originals/2026/12/${id}`, sha256: hash, capturedAt: at, uploadedAt: at,
    byteSize: 1200, fileName, contentType: "image/heic", ext: "heic",
  })) };
}

describe("duplicate detection", () => {
  it("reports a hash as new, then as a duplicate after complete", async () => {
    const { vault } = app();
    const first = await vault.handle({
      method: "POST",
      path: "/api/uploads/check-hash",
      query: {},
      body: { sha256: hash },
    });
    expect(first.body).toEqual({ exists: false });

    const uploaded = await upload(vault, "IMG_1.HEIC");
    expect(uploaded.completed.status).toBe(200);

    const again = await vault.handle({
      method: "POST",
      path: "/api/uploads/check-hash",
      query: {},
      body: { sha256: hash },
    });
    expect(again.body).toMatchObject({ exists: true });
  });

  it("keeps a second copy of the same hash and hides it from the timeline", async () => {
    const { vault, catalog } = app();
    const first = await upload(vault, "IMG_1.HEIC");
    const second = await storeCopy(catalog, "IMG_1-copy.HEIC");
    expect(second.stored.duplicateOf).toBe(first.assetId);

    const canonical = await catalog.getAsset(first.assetId);
    const duplicate = await catalog.getAsset(second.assetId);
    expect(canonical?.hasDuplicates).toBe(true);
    expect(canonical?.duplicateCount).toBe(1);
    expect(duplicate?.duplicateOf).toBe(first.assetId);
    expect(duplicate?.hiddenFromLibrary).toBe(true);
    expect(duplicate?.originalKey).toBeTruthy();

    await catalog.putAsset({ ...(canonical!), status: "ready" });
    await catalog.putAsset({ ...(duplicate!), status: "ready" });

    const timeline = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { sort: "captured", order: "desc" },
      body: {},
    });
    const ids = (timeline.body as { items: { id: string }[] }).items.map((item) => item.id);
    expect(ids).toContain(first.assetId);
    expect(ids).not.toContain(second.assetId);

    const group = await vault.handle({
      method: "GET",
      path: `/api/assets/${first.assetId}/duplicates`,
      query: {},
      body: {},
    });
    expect(group.status).toBe(200);
    expect((group.body as { duplicates: { id: string }[] }).duplicates.map((item) => item.id)).toContain(second.assetId);
  });

  const post = (vault: VaultApp, id: string, action: "delete" | "restore") =>
    vault.handle({ method: "POST", path: `/api/assets/${id}/${action}`, query: {}, body: {} });

  it("puts a restored copy back into its group", async () => {
    const { vault, catalog } = app();
    const main = await upload(vault, "IMG_1.HEIC");
    const copy = await storeCopy(catalog, "IMG_1-copy.HEIC");
    await post(vault, copy.assetId, "delete");
    expect((await catalog.getAsset(main.assetId))?.hasDuplicates).toBe(false);

    await post(vault, copy.assetId, "restore");
    expect(await catalog.getAsset(main.assetId)).toMatchObject({ hasDuplicates: true, duplicateCount: 1 });
    expect((await catalog.getAsset(copy.assetId))?.duplicateOf).toBe(main.assetId);
  });

  it("shows a restored copy on the timeline when its main photo is still in Trash", async () => {
    const { vault, catalog } = app();
    const main = await upload(vault, "IMG_1.HEIC");
    const copy = await storeCopy(catalog, "IMG_1-copy.HEIC");
    await post(vault, copy.assetId, "delete");
    await post(vault, main.assetId, "delete");

    await post(vault, copy.assetId, "restore");
    expect(await catalog.getAsset(copy.assetId)).toMatchObject({ duplicateOf: null, hiddenFromLibrary: false, deletedAt: null });

    await post(vault, main.assetId, "restore");
    expect(await catalog.getAsset(main.assetId)).toMatchObject({ duplicateOf: null, hasDuplicates: true, duplicateCount: 1 });
    expect((await catalog.getAsset(copy.assetId))?.duplicateOf).toBe(main.assetId);
  });

  it("makes a restored main photo lead the group again after a copy was promoted", async () => {
    const { vault, catalog } = app();
    const main = await upload(vault, "IMG_1.HEIC");
    const second = await storeCopy(catalog, "IMG_2.HEIC");
    const third = await storeCopy(catalog, "IMG_3.HEIC");
    await post(vault, main.assetId, "delete");
    const copies = await Promise.all([second, third].map((item) => catalog.getAsset(item.assetId)));
    expect(copies.filter((item) => item?.duplicateOf === null)).toHaveLength(1);

    await post(vault, main.assetId, "restore");
    expect(await catalog.getAsset(main.assetId)).toMatchObject({ duplicateOf: null, duplicateCount: 2 });
    for (const id of [second.assetId, third.assetId]) {
      expect(await catalog.getAsset(id)).toMatchObject({ duplicateOf: main.assetId, hiddenFromLibrary: true });
    }
  });
});

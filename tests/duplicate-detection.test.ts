import { describe, expect, it } from "vitest";
import { VaultApp } from "../apps/api/src/app.ts";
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

  it("stores a second upload of the same hash and hides it from the timeline", async () => {
    const { vault, catalog } = app();
    const first = await upload(vault, "IMG_1.HEIC");
    const second = await upload(vault, "IMG_1-copy.HEIC");
    expect(second.completed.status).toBe(200);
    expect((second.completed.body as { duplicate?: boolean }).duplicate).toBe(true);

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
});

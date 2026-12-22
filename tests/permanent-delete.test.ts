import { describe, expect, it, vi } from "vitest";
import { MemoryRows, PeopleStore, derivedKeys, type Asset } from "@photovault/shared";
import { VaultApp } from "../apps/api/src/app.ts";
import { assetMetaItem, newAsset } from "../apps/api/src/catalog.ts";
import { DynamoCatalog } from "../apps/api/src/dynamo-catalog.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { AwsObjectStore, MemoryObjectStore } from "../apps/api/src/s3.ts";

const OLD = "2026-01-02T00:00:00.000Z";
const face = (id: string, personId: string) => ({ id, personId, confidence: 99, box: { left: 0, top: 0, width: 0.5, height: 0.5 } });

function photo(id: string, extra: Partial<Asset> = {}): Asset {
  return newAsset({
    id, type: "photo", originalKey: `originals/2026/01/${id}.jpg`, sha256: id.padEnd(64, "0"), capturedAt: OLD, uploadedAt: OLD,
    byteSize: 10, fileName: `${id}.jpg`, contentType: "image/jpeg", ext: "jpg", status: "ready", enrichStatus: "ready", ...extra,
  });
}

async function vaultWith(...assets: Asset[]) {
  const catalog = new MemoryCatalog();
  const store = new MemoryObjectStore();
  const rows = new MemoryRows();
  const people = new PeopleStore(rows);
  const eraseFaces = vi.fn(async () => undefined);
  for (const asset of assets) {
    await catalog.putAsset(asset);
    if (!asset.duplicateOf) await catalog.setHash(asset.sha256, asset.id);
    for (const key of [asset.originalKey, derivedKeys(asset.id).thumb, derivedKeys(asset.id).preview]) await store.putBytes(key, Buffer.from("x"), "image/jpeg");
    for (const { id, personId } of asset.faces ?? []) {
      await people.putPerson({ id: personId, name: personId });
      await rows.put({ pk: `PERSON#${personId}`, sk: `FACE#${id}`, faceId: id, assetId: asset.id, personId });
      await rows.put({ pk: `FACE#${id}`, sk: "META", faceId: id, assetId: asset.id, personId });
    }
  }
  const app = new VaultApp(catalog, store, { mediaBaseUrl: "", cookieDomain: "", keyPairId: "", privateKeyPem: "" }, people, eraseFaces);
  const post = (path: string, body: unknown = {}) => app.handle({ method: "POST", path: `/api${path}`, query: {}, body });
  const get = (path: string) => app.handle({ method: "GET", path: `/api${path}`, query: {}, body: {} });
  return { catalog, store, people, eraseFaces, post, get };
}

describe("delete forever", () => {
  it("erases a trashed photo everywhere and nothing else", async () => {
    const { catalog, store, people, eraseFaces, post, get } = await vaultWith(
      photo("photo-gone", { faces: [face("f1", "Ana"), face("f2", "Ben")] }),
      photo("photo-kept", { faces: [face("f3", "Ana")] }),
    );
    await post("/assets/photo-gone/delete");
    expect((await post("/assets/photo-gone/purge")).status).toBe(200);

    expect([...store.files.keys()].filter((key) => key.includes("photo-gone"))).toEqual([]);
    expect([...store.files.keys()]).toHaveLength(3);
    expect(eraseFaces).toHaveBeenCalledWith(["f1", "f2"]);
    expect((await people.listPeople()).map((person) => person.name)).toEqual(["Ana"]);
    expect((await get("/trash")).body).toMatchObject({ items: [] });
    expect((await get("/assets/photo-gone")).status).toBe(404);
    expect(await catalog.getAsset("photo-kept")).toBeTruthy();
    // The same file can be uploaded again as a new photo.
    expect(await catalog.getHash(photo("photo-gone").sha256)).toBeNull();
  });

  it("refuses items that are not in Trash or are still being scanned", async () => {
    const { store, post } = await vaultWith(photo("photo-live"), photo("photo-new", { status: "processing", uploadedAt: new Date().toISOString() }));
    expect((await post("/assets/photo-live/purge")).status).toBe(409);
    await post("/assets/photo-new/delete");
    expect((await post("/assets/photo-new/purge")).status).toBe(409);
    expect(store.files.size).toBe(6);
    expect((await post("/assets/photo-none/purge")).status).toBe(404);
  });

  it("keeps the item in Trash when storage fails, so it can be tried again", async () => {
    const { catalog, store, post } = await vaultWith(photo("photo-gone"));
    await post("/assets/photo-gone/delete");
    const failing = vi.spyOn(store, "purge").mockRejectedValueOnce(new Error("AccessDenied"));
    await expect(post("/assets/photo-gone/purge")).rejects.toThrow("AccessDenied");
    expect((await catalog.getAsset("photo-gone"))?.deletedAt).toBeTruthy();
    failing.mockRestore();
    expect((await post("/assets/photo-gone/purge")).status).toBe(200);
  });

  it("leaves the other copies of a duplicate visible and usable", async () => {
    const sha256 = "c".repeat(64);
    const copy = (id: string) => photo(id, { sha256, canonicalId: "photo-main", duplicateOf: "photo-main", hiddenFromLibrary: true });
    const { catalog, store, post, get } = await vaultWith(photo("photo-main", { sha256, hasDuplicates: true, duplicateCount: 2 }), copy("photo-copy1"), copy("photo-copy2"));
    await post("/assets/photo-main/delete");
    await post("/assets/photo-main/purge");
    const listed = ((await get("/assets")).body as { items: Asset[] }).items.map((item) => item.id);
    expect(listed).toEqual(["photo-copy1"]);
    expect((await catalog.getHash(sha256))?.assetId).toBe("photo-copy1");
    expect(await store.exists("originals/2026/01/photo-copy2.jpg")).toBe(true);
  });

  it("restores a trashed copy whose main photo was deleted forever", async () => {
    const { post, get } = await vaultWith(
      photo("photo-main", { hasDuplicates: true, duplicateCount: 1 }),
      photo("photo-copy", { sha256: photo("photo-main").sha256, canonicalId: "photo-main", duplicateOf: "photo-main", hiddenFromLibrary: true }),
    );
    for (const id of ["photo-copy", "photo-main"]) await post(`/assets/${id}/delete`);
    await post("/assets/photo-main/purge");
    await post("/assets/photo-copy/restore");
    expect(((await get("/assets")).body as { items: Asset[] }).items.map((item) => item.id)).toEqual(["photo-copy"]);
  });
});

describe("delete forever on AWS", () => {
  const id = "11111111-aaaa";
  const key = `originals/2026/01/${id}.jpg`;

  function s3(errors: unknown[] = []) {
    const sent: { name: string; input: any }[] = [];
    const client = { send: async (command: { constructor: { name: string }; input: any }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      if (command.constructor.name === "DeleteObjectsCommand") return { Errors: errors };
      if (command.input.Bucket === "derived") return command.input.KeyMarker
        ? { Versions: [{ Key: `derived/${id}/preview.webp`, VersionId: "d2" }] }
        : { Versions: [{ Key: `derived/${id}/thumb.webp`, VersionId: "d1" }], IsTruncated: true, NextKeyMarker: "k", NextVersionIdMarker: "v" };
      return { Versions: [{ Key: key, VersionId: "o1" }, { Key: `${key}.other`, VersionId: "no" }], DeleteMarkers: [{ Key: key, VersionId: "o2" }] };
    } };
    return { sent, store: new AwsObjectStore("originals", client as never, "derived") };
  }

  it("deletes every version by id, across pages, and only this item's files", async () => {
    const { sent, store } = s3();
    await store.purge(id, key);
    const deletes = sent.filter((item) => item.name === "DeleteObjectsCommand");
    expect(deletes.map((item) => [item.input.Bucket, item.input.Delete.Objects.map((object: { VersionId: string }) => object.VersionId)])).toEqual([
      ["derived", ["d1"]], ["derived", ["d2"]], ["originals", ["o1", "o2"]],
    ]);
  });

  it("stops before the original if a file cannot be deleted, and rejects mismatched keys", async () => {
    const { sent, store } = s3([{ Code: "AccessDenied" }]);
    await expect(store.purge(id, key)).rejects.toThrow("AccessDenied");
    expect(sent.some((item) => item.input.Bucket === "originals")).toBe(false);
    const clean = s3();
    await expect(clean.store.purge(id, "originals/2026/01/someone-else.jpg")).rejects.toThrow("Refusing");
    await expect(clean.store.purge("", "originals/")).rejects.toThrow("Refusing");
    expect(clean.sent).toEqual([]);
  });

  it("removes the item's rows but leaves a hash that now belongs to another copy", async () => {
    const asset = photo("photo-gone", { deletedAt: OLD, duplicateOf: "photo-main", perceptualHash: "ff" });
    const catalog = new DynamoCatalog("vault");
    let transaction: { Delete: { Key: { pk: string; sk: string } } }[] = [];
    (catalog as unknown as { doc: unknown }).doc = { send: async ({ input }: { input: any }) => {
      if (input.TransactItems) transaction = input.TransactItems;
      if (input.KeyConditionExpression) return { Items: [assetMetaItem(asset), { pk: "ASSET#photo-gone", sk: "LIST#TRASH#ALL" }, { pk: "ASSET#photo-gone", sk: "LIST#TRASH#photo" }] };
      return { Item: { assetId: input.Key?.pk.startsWith("PHASH#") ? "photo-gone" : "photo-main" } };
    } };
    await catalog.purge(asset);
    expect(transaction.map((item) => `${item.Delete.Key.pk}|${item.Delete.Key.sk}`)).toEqual([
      "ASSET#photo-gone|META", "ASSET#photo-gone|LIST#TRASH#ALL", "ASSET#photo-gone|LIST#TRASH#photo", "DUP#photo-main|ASSET#photo-gone", "PHASH#ff|ASSET",
    ]);
  });
});

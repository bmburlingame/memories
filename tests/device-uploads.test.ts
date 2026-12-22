import { describe, expect, it } from "vitest";
import { VaultApp } from "../apps/api/src/app.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";
import type { AssetView } from "../apps/mobile/src/types.ts";
import { uploadedMatcher } from "../apps/mobile/src/uploaded-files.ts";

const PHONE = "phone-aaaa";
const OTHER = "phone-bbbb";
const TAKEN = Date.parse("2026-12-20T10:00:00Z");

function vault() {
  const catalog = new MemoryCatalog();
  const store = new MemoryObjectStore();
  const app = new VaultApp(catalog, store, { mediaBaseUrl: "", cookieDomain: "", keyPairId: "", privateKeyPem: "" });
  const post = (path: string, body: unknown = {}) => app.handle({ method: "POST", path: `/api${path}`, query: {}, body });
  const start = (hash: string, id: string | undefined, fileName: string, takenAt = TAKEN) => post("/uploads", {
    sha256: hash.repeat(64), fileName, contentType: "image/jpeg", byteSize: 10, device: id && { id, fileName, takenAt },
  });
  const upload = async (hash: string, id: string | undefined, fileName: string, takenAt = TAKEN) => {
    const { uploadId, assetId } = (await start(hash, id, fileName, takenAt)).body as { uploadId: string; assetId: string };
    await post(`/uploads/${uploadId}/complete`, { parts: [{ partNumber: 1, etag: "x" }] });
    return assetId;
  };
  const uploads = async (id: string) =>
    ((await app.handle({ method: "GET", path: `/api/devices/${id}/uploads`, query: {}, body: {} })).body as { uploads: { fileName: string }[] }).uploads;
  return { catalog, store, post, start, upload, uploads };
}

describe("uploads by device", () => {
  it("lists what each device uploaded, only once the upload finishes", async () => {
    const { start, upload, uploads } = vault();
    await upload("a", PHONE, "IMG_0001.HEIC");
    await start("b", PHONE, "IMG_0002.HEIC");
    await upload("c", OTHER, "IMG_0001.HEIC");
    await upload("d", undefined, "old-app.jpg");
    expect(await uploads(PHONE)).toEqual([{ fileName: "img_0001.heic", takenAt: TAKEN }]);
    expect(await uploads(OTHER)).toHaveLength(1);
  });

  it("refuses a repeat from any device, stores nothing, and remembers that device has it", async () => {
    const { catalog, store, start, upload, uploads } = vault();
    const id = await upload("a", PHONE, "IMG_0001.HEIC");
    const again = await start("a", OTHER, "renamed.heic");
    expect(again).toMatchObject({ status: 409, body: { duplicate: true, inTrash: false, assetId: id } });
    expect(catalog.assets.size).toBe(1);
    expect(store.completed.size).toBe(1);
    expect(await uploads(OTHER)).toEqual([{ fileName: "renamed.heic", takenAt: TAKEN }]);
  });

  it("refuses a repeat of something in Trash, and allows it after deleting forever", async () => {
    const { catalog, post, start, upload, uploads } = vault();
    const id = await upload("a", PHONE, "IMG_0001.HEIC");
    await post(`/assets/${id}/delete`);
    expect((await start("a", PHONE, "IMG_0001.HEIC")).body).toMatchObject({ inTrash: true });
    await catalog.putAsset({ ...(await catalog.getAsset(id))!, status: "ready", enrichStatus: "ready" });
    expect((await post(`/assets/${id}/purge`)).status).toBe(200);
    expect(await uploads(PHONE)).toEqual([]);
    expect((await start("a", PHONE, "IMG_0001.HEIC")).status).toBe(200);
  });
});

describe("matching photos on the phone", () => {
  const file = (filename: string, creationTime = TAKEN) => ({ filename, creationTime, width: 4032, height: 3024 });
  const asset = (over: Partial<AssetView>) => ({ fileName: "IMG_0001.HEIC", capturedAt: new Date(TAKEN).toISOString(), capturedAtSource: "metadata", width: 3024, height: 4032, ...over }) as AssetView;
  const lastYear = TAKEN - 365 * 24 * 3600 * 1000;

  it("recognizes this phone's uploads, but not a different photo that reuses the name", () => {
    const uploaded = uploadedMatcher([{ fileName: "img_0001.heic", takenAt: TAKEN }], []);
    expect(uploaded(file("IMG_0001.HEIC"))).toBe(true);
    expect(uploaded(file("IMG_0001.HEIC", lastYear))).toBe(false);
    expect(uploaded(file("IMG_0002.HEIC"))).toBe(false);
  });

  it("recognizes earlier uploads in the vault despite time zones, but not another phone's photo", () => {
    const uploaded = uploadedMatcher([], [asset({})]);
    expect(uploaded(file("IMG_0001.HEIC", TAKEN + 13 * 3600 * 1000))).toBe(true);
    expect(uploaded(file("IMG_0001.HEIC", lastYear))).toBe(false);
  });

  it("falls back to picture size when the vault has no capture date", () => {
    const undated = { capturedAtSource: "upload" as const, capturedAt: "2026-12-21T00:00:00Z" };
    expect(uploadedMatcher([], [asset(undated)])(file("IMG_0001.HEIC", lastYear))).toBe(true);
    expect(uploadedMatcher([], [asset({ ...undated, width: 800 })])(file("IMG_0001.HEIC"))).toBe(false);
  });
});

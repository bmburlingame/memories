import { describe, expect, it } from "vitest";
import { VaultApp } from "../apps/api/src/app.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";

function app() {
  return new VaultApp(new MemoryCatalog(), new MemoryObjectStore(), {
    mediaBaseUrl: "",
    cookieDomain: "",
    keyPairId: "",
    privateKeyPem: "",
  });
}

const hash = "a".repeat(64);

describe("duplicate detection", () => {
  it("reports a hash as new, then as a duplicate after complete", async () => {
    const vault = app();
    const first = await vault.handle({
      method: "POST",
      path: "/api/uploads/check-hash",
      query: {},
      body: { sha256: hash },
    });
    expect(first.body).toEqual({ exists: false });

    const started = await vault.handle({
      method: "POST",
      path: "/api/uploads",
      query: {},
      body: { sha256: hash, fileName: "IMG_1.HEIC", contentType: "image/heic", byteSize: 1200 },
    });
    expect(started.status).toBe(200);
    const uploadId = (started.body as { uploadId: string }).uploadId;

    const completed = await vault.handle({
      method: "POST",
      path: `/api/uploads/${uploadId}/complete`,
      query: {},
      body: { parts: [{ partNumber: 1, etag: '"abc"' }] },
    });
    expect(completed.status).toBe(200);

    const again = await vault.handle({
      method: "POST",
      path: "/api/uploads/check-hash",
      query: {},
      body: { sha256: hash },
    });
    expect(again.body).toMatchObject({ exists: true });

    const dupStart = await vault.handle({
      method: "POST",
      path: "/api/uploads",
      query: {},
      body: { sha256: hash, fileName: "IMG_1.HEIC", contentType: "image/heic", byteSize: 1200 },
    });
    expect(dupStart.status).toBe(409);
  });
});

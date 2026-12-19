import { describe, expect, it } from "vitest";
import { PAGE_SIZE } from "../packages/shared/src/index.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { newAsset } from "../apps/api/src/catalog.ts";
import { VaultApp } from "../apps/api/src/app.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";

async function fill(count: number) {
  const catalog = new MemoryCatalog();
  for (let i = 0; i < count; i += 1) {
    const day = String((i % 28) + 1).padStart(2, "0");
    await catalog.putAsset(
      newAsset({
        id: `asset-${String(i).padStart(3, "0")}`,
        type: i % 2 === 0 ? "photo" : "video",
        originalKey: `originals/2026/12/asset-${i}.jpg`,
        sha256: i.toString(16).padStart(64, "0"),
        capturedAt: `2026-12-${day}T12:00:00.000Z`,
        uploadedAt: `2026-11-${day}T08:00:00.000Z`,
        byteSize: 1000 + i,
        fileName: `file-${i}.jpg`,
        contentType: "image/jpeg",
        ext: "jpg",
        status: "ready",
      }),
    );
  }
  return catalog;
}

describe("timeline pagination and sort", () => {
  it("pages 60 live items and never returns trash", async () => {
    const catalog = await fill(70);
    await catalog.softDelete("asset-000", "2026-12-19T00:00:00.000Z");
    const vault = new VaultApp(catalog, new MemoryObjectStore(), {
      mediaBaseUrl: "",
      cookieDomain: "",
      keyPairId: "",
      privateKeyPem: "",
    });

    const first = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { sort: "captured", order: "desc" },
      body: {},
    });
    const page1 = first.body as { items: { id: string; capturedAt: string }[]; cursor: string | null };
    expect(page1.items).toHaveLength(PAGE_SIZE);
    expect(page1.items.map((item) => item.id)).not.toContain("asset-000");
    expect(page1.cursor).toBeTruthy();

    const second = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { sort: "captured", order: "desc", cursor: page1.cursor ?? undefined },
      body: {},
    });
    const page2 = second.body as { items: { id: string }[] };
    expect(page2.items.length).toBe(9);
    const ids = [...page1.items, ...page2.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(69);
  });

  it("sorts by capture date ascending and can filter photos", async () => {
    const catalog = await fill(10);
    const vault = new VaultApp(catalog, new MemoryObjectStore(), {
      mediaBaseUrl: "",
      cookieDomain: "",
      keyPairId: "",
      privateKeyPem: "",
    });
    const asc = await vault.handle({
      method: "GET",
      path: "/api/assets",
      query: { sort: "captured", order: "asc", type: "photo" },
      body: {},
    });
    const items = (asc.body as { items: { type: string; capturedAt: string }[] }).items;
    expect(items.every((item) => item.type === "photo")).toBe(true);
    const dates = items.map((item) => item.capturedAt);
    expect(dates).toEqual([...dates].sort());
  });
});

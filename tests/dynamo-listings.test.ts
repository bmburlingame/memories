import { describe, expect, it } from "vitest";
import { newAsset, assetMetaItem } from "../apps/api/src/catalog.ts";
import { DynamoCatalog } from "../apps/api/src/dynamo-catalog.ts";

describe("dynamo listing rewrites", () => {
  it("touches each key once per transaction, as DynamoDB requires, when filing or favoriting a live asset", async () => {
    const asset = newAsset({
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
    });
    const catalog = new DynamoCatalog("vault");
    const transactions: Record<string, { Key?: { pk: string; sk: string }; Item?: { pk: string; sk: string } }>[][] = [];
    (catalog as unknown as { doc: unknown }).doc = {
      send: async (command: { input: { TransactItems?: (typeof transactions)[number] } }) => {
        if (command.input.TransactItems) transactions.push(command.input.TransactItems);
        return { Item: assetMetaItem(asset) };
      },
    };

    await catalog.setFolder("photo-1", "trip");
    await catalog.setFavorite("photo-1", true);
    await catalog.softDelete("photo-1", "2026-12-20T00:00:00.000Z");

    expect(transactions).toHaveLength(3);
    for (const items of transactions) {
      const keys = items.map((item) => {
        const target = Object.values(item)[0];
        const key = target.Key ?? target.Item!;
        return `${key.pk}|${key.sk}`;
      });
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(transactions[2].filter((item) => "Delete" in item)).toHaveLength(2);
  });
});

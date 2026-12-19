import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { PAGE_SIZE, type Asset } from "@photovault/shared";
import {
  assetMetaItem,
  listingRows,
  type Catalog,
  type HashRecord,
  type ListQuery,
  type ListResult,
} from "./catalog.js";

export class DynamoCatalog implements Catalog {
  private readonly doc: DynamoDBDocumentClient;

  constructor(private readonly tableName: string, client = new DynamoDBClient({})) {
    this.doc = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  async getAsset(id: string): Promise<Asset | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `ASSET#${id}`, sk: "META" } }),
    );
    return result.Item ? itemToAsset(result.Item) : null;
  }

  async putAsset(asset: Asset): Promise<void> {
    const rows = listingRows(asset);
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.tableName, Item: assetMetaItem(asset) } },
          ...rows.map((Item) => ({ Put: { TableName: this.tableName, Item } })),
        ],
      }),
    );
  }

  async getHash(sha256: string): Promise<HashRecord | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `HASH#${sha256}`, sk: "ASSET" } }),
    );
    if (!result.Item) return null;
    return { sha256, assetId: String(result.Item.assetId) };
  }

  async putHashLock(sha256: string, assetId: string): Promise<"created" | "exists"> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            pk: `HASH#${sha256}`,
            sk: "ASSET",
            sha256,
            assetId,
            gsi3pk: `HASH#${sha256}`,
            gsi3sk: `ASSET#${assetId}`,
          },
          ConditionExpression: "attribute_not_exists(pk)",
        }),
      );
      return "created";
    } catch (error) {
      if ((error as { name?: string }).name === "ConditionalCheckFailedException") return "exists";
      throw error;
    }
  }

  async list(query: ListQuery): Promise<ListResult> {
    const index = query.sort === "uploaded" ? "gsi2" : "gsi1";
    const pkName = query.sort === "uploaded" ? "gsi2pk" : "gsi1pk";
    const partition = query.type
      ? `${query.scope}#${query.type}`
      : `${query.scope}#ALL`;
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: index,
        KeyConditionExpression: `${pkName} = :pk`,
        ExpressionAttributeValues: { ":pk": partition },
        ScanIndexForward: query.order === "asc",
        Limit: query.limit ?? PAGE_SIZE,
        ExclusiveStartKey: query.cursor,
      }),
    );
    const items: Asset[] = [];
    for (const row of result.Items ?? []) {
      const asset = await this.getAsset(String(row.assetId));
      if (asset) items.push(asset);
    }
    return { items, lastKey: result.LastEvaluatedKey as Record<string, unknown> | undefined };
  }

  async listTrash(cursor?: Record<string, unknown>, limit?: number): Promise<ListResult> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: "gsi5",
        KeyConditionExpression: "gsi5pk = :pk",
        ExpressionAttributeValues: { ":pk": "TRASH" },
        ScanIndexForward: false,
        Limit: limit ?? PAGE_SIZE,
        ExclusiveStartKey: cursor,
      }),
    );
    const seen = new Set<string>();
    const items: Asset[] = [];
    for (const row of result.Items ?? []) {
      const id = String(row.assetId);
      if (seen.has(id)) continue;
      seen.add(id);
      const asset = await this.getAsset(id);
      if (asset?.deletedAt) items.push(asset);
    }
    return { items, lastKey: result.LastEvaluatedKey as Record<string, unknown> | undefined };
  }

  async softDelete(id: string, deletedAt: string): Promise<Asset | null> {
    const asset = await this.getAsset(id);
    if (!asset) return null;
    if (asset.deletedAt) return asset;
    const updated = { ...asset, deletedAt };
    await this.rewriteListings(asset, updated);
    return updated;
  }

  async restore(id: string): Promise<Asset | null> {
    const asset = await this.getAsset(id);
    if (!asset) return null;
    const updated = { ...asset, deletedAt: null };
    await this.rewriteListings(asset, updated);
    return updated;
  }

  private async rewriteListings(previous: Asset, next: Asset): Promise<void> {
    const oldRows = listingRows(previous);
    const newRows = listingRows(next);
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.tableName, Item: assetMetaItem(next) } },
          ...oldRows.map((row) => ({
            Delete: { TableName: this.tableName, Key: { pk: row.pk, sk: row.sk } },
          })),
          ...newRows.map((Item) => ({ Put: { TableName: this.tableName, Item } })),
        ],
      }),
    );
  }

  async putUpload(session: Record<string, unknown>): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { pk: `UPLOAD#${session.id}`, sk: "META", ...session },
      }),
    );
  }

  async getUpload(id: string): Promise<Record<string, unknown> | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `UPLOAD#${id}`, sk: "META" } }),
    );
    return (result.Item as Record<string, unknown> | undefined) ?? null;
  }

  async deleteUpload(id: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({ TableName: this.tableName, Key: { pk: `UPLOAD#${id}`, sk: "META" } }),
    );
  }

  async ensureUnfiledFolder(): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: "FOLDER#UNFILED",
          sk: "META",
          folderId: "UNFILED",
          name: "Unfiled",
        },
      }),
    );
  }
}

function itemToAsset(item: Record<string, unknown>): Asset {
  return {
    id: String(item.id),
    type: item.type as Asset["type"],
    originalKey: String(item.originalKey),
    sha256: String(item.sha256),
    capturedAt: String(item.capturedAt),
    uploadedAt: String(item.uploadedAt),
    width: (item.width as number | null) ?? null,
    height: (item.height as number | null) ?? null,
    durationSec: (item.durationSec as number | null) ?? null,
    gps: (item.gps as Asset["gps"]) ?? null,
    status: item.status as Asset["status"],
    deletedAt: (item.deletedAt as string | null) ?? null,
    folderId: String(item.folderId),
    byteSize: Number(item.byteSize),
    fileName: String(item.fileName),
    contentType: String(item.contentType),
    ext: String(item.ext),
    backupStatus: item.backupStatus as Asset["backupStatus"],
    enrichStatus: "disabled",
  };
}

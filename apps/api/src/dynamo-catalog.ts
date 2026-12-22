import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { PAGE_SIZE, UNFILED_FOLDER_ID, type Asset } from "@photovault/shared";
import {
  assetMatchesList,
  assetMetaItem,
  duplicateMemberItem,
  listingRows,
  normalizeAsset,
  type Catalog,
  type Folder,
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
    const previous = await this.getAsset(asset.id);
    if (previous) {
      await this.rewriteListings(previous, asset);
      return;
    }
    const rows = listingRows(asset);
    const member = duplicateMemberItem(asset);
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.tableName, Item: assetMetaItem(asset) } },
          ...rows.map((Item) => ({ Put: { TableName: this.tableName, Item } })),
          ...(member ? [{ Put: { TableName: this.tableName, Item: member } }] : []),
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

  async setHash(sha256: string, assetId: string): Promise<void> {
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
      }),
    );
  }

  async getPerceptualHash(perceptualHash: string): Promise<HashRecord | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `PHASH#${perceptualHash}`, sk: "ASSET" } }),
    );
    if (!result.Item) return null;
    return { sha256: perceptualHash, assetId: String(result.Item.assetId) };
  }

  async putPerceptualHashLock(perceptualHash: string, assetId: string): Promise<"created" | "exists"> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            pk: `PHASH#${perceptualHash}`,
            sk: "ASSET",
            perceptualHash,
            assetId,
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

  async setPerceptualHash(perceptualHash: string, assetId: string): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: `PHASH#${perceptualHash}`,
          sk: "ASSET",
          perceptualHash,
          assetId,
        },
      }),
    );
  }

  async listDuplicates(canonicalId: string): Promise<Asset[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": `DUP#${canonicalId}` },
      }),
    );
    const items: Asset[] = [];
    for (const row of result.Items ?? []) {
      const asset = await this.getAsset(String(row.assetId ?? row.id));
      if (asset) items.push(asset);
    }
    if (items.length) return items.sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt) || a.id.localeCompare(b.id));
    const fallback: Asset[] = [];
    const listed = await this.list({ sort: "uploaded", order: "asc", scope: "LIVE", includeDuplicates: true, limit: 500 });
    for (const asset of listed.items) {
      if (asset.duplicateOf === canonicalId) fallback.push(asset);
    }
    return fallback;
  }

  async list(query: ListQuery): Promise<ListResult> {
    const page = await this.queryAssets(query, query.cursor, query.limit ?? PAGE_SIZE);
    return {
      items: page.items.filter((asset) => assetMatchesList(asset, query)),
      lastKey: page.lastKey,
    };
  }

  private async queryAssets(
    query: ListQuery,
    cursor: Record<string, unknown> | undefined,
    limit: number,
  ): Promise<ListResult> {
    const useFolder = Boolean(query.folderId);
    const index = useFolder ? "gsi4" : query.sort === "uploaded" ? "gsi2" : "gsi1";
    const pkName = useFolder ? "gsi4pk" : query.sort === "uploaded" ? "gsi2pk" : "gsi1pk";
    const partition = useFolder
      ? `FOLDER#${query.folderId}#${query.scope}`
      : query.type
        ? `${query.scope}#${query.type}`
        : `${query.scope}#ALL`;
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: index,
        KeyConditionExpression: `${pkName} = :pk`,
        ExpressionAttributeValues: { ":pk": partition },
        ScanIndexForward: query.order === "asc",
        Limit: limit,
        ExclusiveStartKey: cursor,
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

  async purge(asset: Asset): Promise<void> {
    const own = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": `ASSET#${asset.id}` },
        ProjectionExpression: "pk, sk",
        ConsistentRead: true,
      }),
    );
    const member = duplicateMemberItem(asset);
    // A hash may already point at another copy of the photo; that one keeps it.
    const hashes: string[] = [];
    if ((await this.getHash(asset.sha256))?.assetId === asset.id) hashes.push(`HASH#${asset.sha256}`);
    if (asset.perceptualHash && (await this.getPerceptualHash(asset.perceptualHash))?.assetId === asset.id) {
      hashes.push(`PHASH#${asset.perceptualHash}`);
    }
    const keys = [...(own.Items ?? []), ...(member ? [member] : [])].map(({ pk, sk }) => ({ pk, sk }));
    if (!keys.length && !hashes.length) return;
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          ...keys.map((Key) => ({ Delete: { TableName: this.tableName, Key } })),
          ...hashes.map((pk) => ({
            Delete: {
              TableName: this.tableName,
              Key: { pk, sk: "ASSET" },
              ConditionExpression: "assetId = :id",
              ExpressionAttributeValues: { ":id": asset.id },
            },
          })),
        ],
      }),
    );
  }

  async setFavorite(id: string, favorite: boolean): Promise<Asset | null> {
    const asset = await this.getAsset(id);
    if (!asset) return null;
    const updated = { ...asset, favorite };
    await this.putAsset(updated);
    return updated;
  }

  async setFolder(id: string, folderId: string): Promise<Asset | null> {
    const asset = await this.getAsset(id);
    if (!asset) return null;
    const updated = { ...asset, folderId };
    await this.rewriteListings(asset, updated);
    return updated;
  }

  async listFolders(): Promise<Folder[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": "FOLDERS" },
      }),
    );
    return (result.Items ?? [])
      .map((item) => ({ id: String(item.folderId), name: String(item.name ?? item.folderId) }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async putFolder(folder: Folder): Promise<void> {
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: this.tableName,
              Item: { pk: `FOLDER#${folder.id}`, sk: "META", folderId: folder.id, name: folder.name },
            },
          },
          {
            Put: {
              TableName: this.tableName,
              Item: { pk: "FOLDERS", sk: `FOLDER#${folder.id}`, folderId: folder.id, name: folder.name },
            },
          },
        ],
      }),
    );
  }

  async getFolder(id: string): Promise<Folder | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `FOLDER#${id}`, sk: "META" } }),
    );
    if (!result.Item) return null;
    return { id: String(result.Item.folderId ?? id), name: String(result.Item.name ?? id) };
  }

  private async rewriteListings(previous: Asset, next: Asset): Promise<void> {
    const oldRows = listingRows(previous);
    const newRows = listingRows(next);
    // A transaction may touch each key only once, so rows that are about to be re-put must not also be deleted.
    const keptKeys = new Set(newRows.map((row) => String(row.sk)));
    const oldMember = duplicateMemberItem(previous);
    const newMember = duplicateMemberItem(next);
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.tableName, Item: assetMetaItem(next) } },
          ...oldRows.filter((row) => !keptKeys.has(String(row.sk))).map((row) => ({
            Delete: { TableName: this.tableName, Key: { pk: row.pk, sk: row.sk } },
          })),
          ...newRows.map((Item) => ({ Put: { TableName: this.tableName, Item } })),
          ...(oldMember && (!newMember || oldMember.pk !== newMember.pk)
            ? [{ Delete: { TableName: this.tableName, Key: { pk: oldMember.pk, sk: oldMember.sk } } }]
            : []),
          ...(newMember ? [{ Put: { TableName: this.tableName, Item: newMember } }] : []),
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
    const existing = await this.getFolder(UNFILED_FOLDER_ID);
    if (existing) {
      const listed = await this.listFolders();
      if (listed.some((folder) => folder.id === UNFILED_FOLDER_ID)) return;
    }
    await this.putFolder({ id: UNFILED_FOLDER_ID, name: "Unfiled" });
  }
}

function itemToAsset(item: Record<string, unknown>): Asset {
  return normalizeAsset({
    id: String(item.id),
    type: item.type as Asset["type"],
    originalKey: String(item.originalKey),
    sha256: String(item.sha256),
    capturedAt: String(item.capturedAt),
    uploadedAt: String(item.uploadedAt),
    capturedAtSource: capturedAtSourceOf(item),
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
    enrichStatus: (item.enrichStatus as Asset["enrichStatus"]) ?? "disabled",
    favorite: Boolean(item.favorite),
    scan: (item.scan as Asset["scan"]) ?? null,
    faces: (item.faces as Asset["faces"]) ?? null,
    searchText: String(item.searchText ?? item.fileName ?? ""),
    perceptualHash: (item.perceptualHash as string | null) ?? null,
    canonicalId: String(item.canonicalId ?? item.id),
    duplicateOf: (item.duplicateOf as string | null) ?? null,
    hasDuplicates: Boolean(item.hasDuplicates),
    duplicateCount: Number(item.duplicateCount ?? 0),
    hiddenFromLibrary: Boolean(item.hiddenFromLibrary),
  });
}

function capturedAtSourceOf(item: Record<string, unknown>): Asset["capturedAtSource"] {
  if (item.capturedAtSource === "metadata" || item.capturedAtSource === "upload") return item.capturedAtSource;
  return String(item.capturedAt) !== String(item.uploadedAt) ? "metadata" : "upload";
}

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  CreateJobCommand,
  DescribeEndpointsCommand,
  GetJobCommand,
  MediaConvertClient,
} from "@aws-sdk/client-mediaconvert";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import {
  assetIdFromOriginalKey,
  derivedKeys,
  emptyScan,
  isHiddenDuplicate,
  PeopleStore,
  scanSearchText,
  type Asset,
  type AssetType,
} from "@photovault/shared";
import sharp from "sharp";
import { readCaptureMetadata } from "./capture-metadata.js";
import { DynamoRows } from "./dynamo-rows.js";
import { applyScan, enrichEnabled, scanAsset } from "./enrich.js";
import { decodePhotoBytes } from "./heic.js";
import { differenceHash } from "./perceptual-hash.js";
import { rekognitionFaces } from "./rekognition-faces.js";

const tableName = process.env.TABLE_NAME ?? "photovault";
const originalsBucket = process.env.ORIGINALS_BUCKET ?? "";
const derivedBucket = process.env.DERIVED_BUCKET ?? "";
const backupBucket = process.env.BACKUP_BUCKET ?? "";
const backupRegion = process.env.BACKUP_REGION ?? "us-west-2";
const mediaConvertRole = process.env.MEDIACONVERT_ROLE ?? "";

const faceCollection = process.env.FACE_COLLECTION ?? "";

const s3 = new S3Client({});
const backupS3 = new S3Client({ region: backupRegion });
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const people = new PeopleStore(new DynamoRows(tableName, doc));

interface StepEvent {
  step: string;
  assetId?: string;
  bucket?: string;
  key?: string;
  jobId?: string;
}

export async function handler(event: StepEvent) {
  switch (event.step) {
    case "mark_processing":
      return markProcessing(event);
    case "extract_metadata":
      return extractMetadata(requireAssetId(event));
    case "process_image":
      return processImage(requireAssetId(event));
    case "start_video":
      return startVideo(requireAssetId(event));
    case "check_video":
      return checkVideo(requireAssetId(event), event.jobId ?? "");
    case "finalize_video":
      return finalizeVideo(requireAssetId(event));
    case "mark_ready":
      return markReady(requireAssetId(event));
    case "enrich":
      return enrich(requireAssetId(event));
    case "scan_faces":
      return scanFaces(requireAssetId(event));
    case "mark_needs_attention":
      return markNeedsAttention(requireAssetId(event));
    default:
      throw new Error(`Unknown step ${event.step}`);
  }
}

function requireAssetId(event: StepEvent): string {
  if (!event.assetId) throw new Error("assetId required");
  return event.assetId;
}

async function markProcessing(event: StepEvent) {
  const key = event.key ?? "";
  const assetId = event.assetId && event.assetId !== "pending" ? event.assetId : assetIdFromOriginalKey(key);
  if (!assetId) throw new Error(`Could not parse assetId from ${key}`);
  const asset = await getAsset(assetId);
  if (!asset) throw new Error(`Asset ${assetId} is missing; upload complete must write META first`);
  if (asset.status === "ready") return { assetId, type: asset.type, skipped: true };
  await putAsset({ ...asset, status: "processing" });
  return { assetId, type: asset.type };
}

async function extractMetadata(assetId: string) {
  const asset = await requireAsset(assetId);
  const bytes = await getOriginal(asset.originalKey);
  let capturedAt = asset.uploadedAt;
  let capturedAtSource: Asset["capturedAtSource"] = "upload";
  let width = asset.width;
  let height = asset.height;
  let durationSec = asset.durationSec;
  let gps = asset.gps;

  try {
    const extracted = await readCaptureMetadata(asset, bytes);
    if (extracted.capturedAt) {
      capturedAt = extracted.capturedAt;
      capturedAtSource = "metadata";
    }
    if (extracted.gps) gps = extracted.gps;
    if (extracted.durationSec != null) durationSec = extracted.durationSec;
  } catch {
    // Capture date stays on the upload-time fallback.
  }

  if (asset.type === "photo") {
    try {
      const decoded = await decodePhotoBytes(asset, bytes);
      const meta = await sharp(decoded, { failOn: "none" }).metadata();
      width = meta.width ?? width;
      height = meta.height ?? height;
    } catch {
      // Dimensions stay unknown until a later retry.
    }
  }

  const backupStatus = await headBackup(asset.originalKey);
  const updated = { ...asset, capturedAt, capturedAtSource, width, height, durationSec, gps, backupStatus };
  await putAsset(updated);
  return { assetId, type: asset.type, capturedAt, capturedAtSource };
}

async function processImage(assetId: string) {
  const asset = await requireAsset(assetId);
  const bytes = await decodePhotoBytes(asset, await getOriginal(asset.originalKey));
  const keys = derivedKeys(assetId);
  const image = sharp(bytes, { failOn: "none" }).rotate();
  const thumb = await image.clone().resize({ width: 400, height: 400, fit: "inside" }).webp({ quality: 72 }).toBuffer();
  const preview = await image.clone().resize({ width: 1600, height: 1600, fit: "inside" }).webp({ quality: 82 }).toBuffer();
  await putDerived(keys.thumb, thumb, "image/webp");
  await putDerived(keys.preview, preview, "image/webp");
  const meta = await sharp(bytes, { failOn: "none" }).metadata();
  const scanJpeg = await image.clone().resize({ width: 1600, height: 1600, fit: "inside" }).jpeg({ quality: 85 }).toBuffer();
  await putDerived(`derived/${assetId}/scan.jpg`, scanJpeg, "image/jpeg");
  let perceptualHash = asset.perceptualHash;
  try {
    perceptualHash = await differenceHash(bytes);
  } catch {
    // Near-duplicate grouping can retry on enrich.
  }
  await putAsset({
    ...asset,
    width: meta.width ?? asset.width,
    height: meta.height ?? asset.height,
    perceptualHash,
  });
  return { assetId, type: "photo" as AssetType };
}

async function startVideo(assetId: string) {
  const asset = await requireAsset(assetId);
  const endpoint = await mediaConvertEndpoint();
  const client = new MediaConvertClient({ endpoint });
  const keys = derivedKeys(assetId);
  const result = await client.send(
    new CreateJobCommand({
      Role: mediaConvertRole,
      Settings: {
        Inputs: [
          {
            FileInput: `s3://${originalsBucket}/${asset.originalKey}`,
            VideoSelector: {},
            AudioSelectors: { "Audio Selector 1": { DefaultSelection: "DEFAULT" } },
          },
        ],
        OutputGroups: [
          {
            Name: "proxy",
            OutputGroupSettings: {
              Type: "FILE_GROUP_SETTINGS",
              FileGroupSettings: { Destination: `s3://${derivedBucket}/derived/${assetId}/` },
            },
            Outputs: [
              {
                NameModifier: "proxy",
                ContainerSettings: { Container: "MP4" },
                VideoDescription: {
                  Height: 720,
                  CodecSettings: {
                    Codec: "H_264",
                    H264Settings: { RateControlMode: "QVBR", MaxBitrate: 2500000 },
                  },
                },
                AudioDescriptions: [
                  {
                    CodecSettings: {
                      Codec: "AAC",
                      AacSettings: { Bitrate: 96000, CodingMode: "CODING_MODE_2_0", SampleRate: 48000 },
                    },
                  },
                ],
              },
              {
                NameModifier: "poster",
                ContainerSettings: { Container: "RAW" },
                VideoDescription: {
                  CodecSettings: {
                    Codec: "FRAME_CAPTURE",
                    FrameCaptureSettings: { FramerateNumerator: 1, FramerateDenominator: 1, MaxCaptures: 1, Quality: 80 },
                  },
                },
              },
            ],
          },
        ],
      },
      UserMetadata: { assetId, thumb: keys.thumb, poster: keys.poster },
    }),
  );
  return { assetId, type: "video" as AssetType, jobId: result.Job?.Id };
}

async function checkVideo(assetId: string, jobId: string) {
  const endpoint = await mediaConvertEndpoint();
  const client = new MediaConvertClient({ endpoint });
  const result = await client.send(new GetJobCommand({ Id: jobId }));
  const status = result.Job?.Status ?? "PROGRESSING";
  const mapped = status === "COMPLETE" ? "COMPLETE" : status === "ERROR" || status === "CANCELED" ? "ERROR" : "PROGRESSING";
  return { assetId, type: "video" as AssetType, jobId, jobStatus: mapped };
}

async function finalizeVideo(assetId: string) {
  const asset = await requireAsset(assetId);
  const keys = derivedKeys(assetId);
  try {
    const poster = await getDerived(keys.poster);
    const thumb = await sharp(poster).resize({ width: 400, height: 400, fit: "inside" }).webp({ quality: 72 }).toBuffer();
    await putDerived(keys.thumb, thumb, "image/webp");
  } catch {
    // MediaConvert frame capture writes poster.0000000.jpg rather than poster.jpg.
    const alt = await firstDerived([
      `derived/${assetId}/poster.0000000.jpg`,
      `derived/${assetId}/poster.0000001.jpg`,
      `derived/${assetId}/poster.jpg`,
    ]);
    if (alt) {
      await putDerived(keys.poster, alt, "image/jpeg");
      const thumb = await sharp(alt).resize({ width: 400, height: 400, fit: "inside" }).webp({ quality: 72 }).toBuffer();
      await putDerived(keys.thumb, thumb, "image/webp");
    }
  }
  const backupStatus = await headBackup(asset.originalKey);
  try {
    const poster = await getDerived(keys.poster);
    await putDerived(`derived/${assetId}/scan.jpg`, await sharp(poster).jpeg({ quality: 85 }).toBuffer(), "image/jpeg");
    const perceptualHash = await differenceHash(poster);
    await putAsset({ ...asset, backupStatus, perceptualHash });
  } catch {
    await putAsset({ ...asset, backupStatus });
  }
  return { assetId, type: "video" as AssetType };
}

async function markReady(assetId: string) {
  const asset = await requireAsset(assetId);
  const backupStatus = await headBackup(asset.originalKey);
  await putAsset({
    ...asset,
    status: "ready",
    backupStatus,
    enrichStatus: asset.enrichStatus === "ready" ? "ready" : "pending",
    scan: asset.scan ?? emptyScan("pending"),
  });
  return { assetId, status: "ready" };
}

async function enrich(assetId: string) {
  const asset = await requireAsset(assetId);
  let bytes: Buffer | null = null;
  try {
    bytes = asset.type === "photo"
      ? await decodePhotoBytes(asset, await getOriginal(asset.originalKey))
      : await getDerived(`derived/${assetId}/scan.jpg`).catch(() => getDerived(derivedKeys(assetId).poster));
  } catch {
    bytes = null;
  }

  let perceptualHash = asset.perceptualHash;
  if (!perceptualHash && bytes) {
    try {
      perceptualHash = await differenceHash(bytes);
    } catch {
      perceptualHash = null;
    }
  }

  const scan = await scanAsset({
    asset,
    bytes,
    derivedBucket,
    scanKey: `derived/${assetId}/scan.jpg`,
  });
  let updated = applyScan({ ...asset, perceptualHash }, scan);
  try {
    updated = await withFaces(updated);
  } catch (error) {
    // Labels and text are still worth saving. The asset keeps faces = null, so the backfill script retries it.
    console.error("Face scan failed", assetId, error);
  }
  updated = await consolidateNearDuplicate(updated);
  await putAsset(updated);
  return { assetId, enrichStatus: updated.enrichStatus, duplicateOf: updated.duplicateOf };
}

async function withFaces(asset: Asset): Promise<Asset> {
  if (!enrichEnabled() || !faceCollection) return asset;
  const faces = asset.faces
    ?? await people.recognize(rekognitionFaces({ collectionId: faceCollection, assetId: asset.id, image: await scanImage(asset) }), asset.id);
  return { ...asset, faces, searchText: await people.searchText(asset, faces) };
}

/** The upright JPEG used for scanning. Assets processed before it existed fall back to their preview or poster. */
async function scanImage(asset: Asset): Promise<Buffer> {
  const keys = derivedKeys(asset.id);
  const saved = await firstDerived([`derived/${asset.id}/scan.jpg`]);
  if (saved) return saved;
  return sharp(await getDerived(asset.type === "photo" ? keys.preview : keys.poster)).jpeg({ quality: 85 }).toBuffer();
}

/** Finds faces in an asset that was scanned before face matching existed. */
async function scanFaces(assetId: string) {
  const asset = await requireAsset(assetId);
  if (asset.faces) return { assetId, faces: asset.faces.length, skipped: true };
  const updated = await withFaces(asset);
  if (!updated.faces) throw new Error("Face scanning is turned off");
  await putAsset(updated);
  return { assetId, faces: updated.faces.length };
}

async function consolidateNearDuplicate(asset: Asset): Promise<Asset> {
  if (!asset.perceptualHash || asset.duplicateOf) return asset;
  const existing = await getPerceptualHash(asset.perceptualHash);
  if (!existing) {
    await putPerceptualHashLock(asset.perceptualHash, asset.canonicalId || asset.id);
    return asset;
  }
  if (existing === asset.id || existing === asset.canonicalId) return asset;
  const canonical = await getAsset(existing);
  const canonicalId = canonical?.canonicalId || existing;
  if (canonicalId === asset.id) return asset;
  if (canonical) {
    const duplicates = await listDuplicateIds(canonicalId);
    await putAsset({
      ...canonical,
      hasDuplicates: true,
      duplicateCount: Math.max(canonical.duplicateCount, duplicates.length + 1),
      hiddenFromLibrary: false,
      duplicateOf: null,
      canonicalId: canonical.id,
    });
  }
  return {
    ...asset,
    canonicalId,
    duplicateOf: canonicalId,
    hiddenFromLibrary: true,
  };
}

async function markNeedsAttention(assetId: string) {
  const asset = await getAsset(assetId);
  if (!asset) return { assetId, status: "needs_attention" };
  await putAsset({ ...asset, status: "needs_attention" });
  return { assetId, status: "needs_attention" };
}

async function getAsset(id: string): Promise<Asset | null> {
  const result = await doc.send(new GetCommand({ TableName: tableName, Key: { pk: `ASSET#${id}`, sk: "META" } }));
  return result.Item ? normalizeProcessingAsset(result.Item as Record<string, unknown>) : null;
}

function normalizeProcessingAsset(item: Record<string, unknown>): Asset {
  const id = String(item.id);
  const scan = (item.scan as Asset["scan"]) ?? null;
  return {
    ...(item as unknown as Asset),
    id,
    scan,
    faces: (item.faces as Asset["faces"]) ?? null,
    searchText: String(item.searchText ?? scanSearchText(scan, String(item.fileName ?? ""))),
    perceptualHash: (item.perceptualHash as string | null) ?? null,
    canonicalId: String(item.canonicalId ?? id),
    duplicateOf: (item.duplicateOf as string | null) ?? null,
    hasDuplicates: Boolean(item.hasDuplicates),
    duplicateCount: Number(item.duplicateCount ?? 0),
    hiddenFromLibrary: Boolean(item.hiddenFromLibrary || item.duplicateOf),
    enrichStatus: (item.enrichStatus as Asset["enrichStatus"]) ?? "pending",
    favorite: Boolean(item.favorite),
  };
}

async function requireAsset(id: string): Promise<Asset> {
  const asset = await getAsset(id);
  if (!asset) throw new Error(`Asset ${id} not found`);
  return asset;
}

async function putAsset(asset: Asset): Promise<void> {
  const previous = await getAsset(asset.id);
  const scope = asset.deletedAt ? "TRASH" : "LIVE";
  const capturedSk = `${asset.capturedAt}#${asset.id}`;
  const uploadedSk = `${asset.uploadedAt}#${asset.id}`;
  const partitions = isHiddenDuplicate(asset) ? [] : [`${scope}#ALL`, `${scope}#${asset.type}`];
  const previousScope = previous?.deletedAt ? "TRASH" : "LIVE";
  const previousPartitions = previous && !isHiddenDuplicate(previous) ? [`${previousScope}#ALL`, `${previousScope}#${previous.type}`] : [];
  const stale = previousPartitions.filter((partition) => !partitions.includes(partition));
  await doc.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: tableName,
            Item: {
              pk: `ASSET#${asset.id}`,
              sk: "META",
              gsi3pk: `HASH#${asset.sha256}`,
              gsi3sk: `ASSET#${asset.id}`,
              ...asset,
            },
          },
        },
        ...stale.map((partition) => ({
          Delete: {
            TableName: tableName,
            Key: { pk: `ASSET#${asset.id}`, sk: `LIST#${partition}` },
          },
        })),
        ...partitions.map((partition) => ({
          Put: {
            TableName: tableName,
            Item: {
              pk: `ASSET#${asset.id}`,
              sk: `LIST#${partition}`,
              assetId: asset.id,
              gsi1pk: partition,
              gsi1sk: capturedSk,
              gsi2pk: partition,
              gsi2sk: uploadedSk,
              gsi4pk: `FOLDER#${asset.folderId}#${scope}`,
              gsi4sk: capturedSk,
              ...(asset.deletedAt ? { gsi5pk: "TRASH", gsi5sk: `${asset.deletedAt}#${asset.id}` } : {}),
            },
          },
        })),
        ...(asset.duplicateOf
          ? [{
              Put: {
                TableName: tableName,
                Item: {
                  pk: `DUP#${asset.duplicateOf}`,
                  sk: `ASSET#${asset.id}`,
                  assetId: asset.id,
                  canonicalId: asset.duplicateOf,
                },
              },
            }]
          : previous?.duplicateOf
            ? [{
                Delete: {
                  TableName: tableName,
                  Key: { pk: `DUP#${previous.duplicateOf}`, sk: `ASSET#${asset.id}` },
                },
              }]
            : []),
      ],
    }),
  );
}

async function getPerceptualHash(perceptualHash: string): Promise<string | null> {
  const result = await doc.send(new GetCommand({ TableName: tableName, Key: { pk: `PHASH#${perceptualHash}`, sk: "ASSET" } }));
  return result.Item ? String(result.Item.assetId) : null;
}

async function putPerceptualHashLock(perceptualHash: string, assetId: string): Promise<void> {
  try {
    await doc.send(
      new TransactWriteCommand({
        TransactItems: [{
          Put: {
            TableName: tableName,
            Item: { pk: `PHASH#${perceptualHash}`, sk: "ASSET", perceptualHash, assetId },
            ConditionExpression: "attribute_not_exists(pk)",
          },
        }],
      }),
    );
  } catch (error) {
    if ((error as { name?: string }).name !== "TransactionCanceledException" && (error as { name?: string }).name !== "ConditionalCheckFailedException") {
      throw error;
    }
  }
}

async function listDuplicateIds(canonicalId: string): Promise<string[]> {
  const result = await doc.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: "pk = :pk",
    ExpressionAttributeValues: { ":pk": `DUP#${canonicalId}` },
  }));
  return (result.Items ?? []).map((item) => String(item.assetId));
}

async function getOriginal(key: string): Promise<Buffer> {
  const result = await s3.send(new GetObjectCommand({ Bucket: originalsBucket, Key: key }));
  return Buffer.from(await result.Body!.transformToByteArray());
}

async function getDerived(key: string): Promise<Buffer> {
  const result = await s3.send(new GetObjectCommand({ Bucket: derivedBucket, Key: key }));
  return Buffer.from(await result.Body!.transformToByteArray());
}

async function firstDerived(keys: string[]): Promise<Buffer | null> {
  for (const key of keys) {
    const bytes = await getDerived(key).catch(() => null);
    if (bytes) return bytes;
  }
  return null;
}

async function putDerived(key: string, body: Buffer, contentType: string): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: derivedBucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

async function headBackup(key: string): Promise<Asset["backupStatus"]> {
  if (!backupBucket) return "pending";
  try {
    await backupS3.send(new HeadObjectCommand({ Bucket: backupBucket, Key: key }));
    return "replicated";
  } catch {
    return "pending";
  }
}

let cachedEndpoint: string | undefined;
async function mediaConvertEndpoint(): Promise<string> {
  if (cachedEndpoint) return cachedEndpoint;
  const client = new MediaConvertClient({});
  const result = await client.send(new DescribeEndpointsCommand({ MaxResults: 1 }));
  cachedEndpoint = result.Endpoints?.[0]?.Url;
  if (!cachedEndpoint) throw new Error("MediaConvert endpoint missing");
  return cachedEndpoint;
}
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  CreateJobCommand,
  DescribeEndpointsCommand,
  GetJobCommand,
  MediaConvertClient,
} from "@aws-sdk/client-mediaconvert";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import {
  assetIdFromOriginalKey,
  derivedKeys,
  type Asset,
  type AssetType,
} from "@photovault/shared";
import exifr from "exifr";
import sharp from "sharp";

const tableName = process.env.TABLE_NAME ?? "photovault";
const originalsBucket = process.env.ORIGINALS_BUCKET ?? "";
const derivedBucket = process.env.DERIVED_BUCKET ?? "";
const backupBucket = process.env.BACKUP_BUCKET ?? "";
const backupRegion = process.env.BACKUP_REGION ?? "us-west-2";
const mediaConvertRole = process.env.MEDIACONVERT_ROLE ?? "";

const s3 = new S3Client({});
const backupS3 = new S3Client({ region: backupRegion });
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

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
  let width = asset.width;
  let height = asset.height;
  let durationSec = asset.durationSec;
  let gps = asset.gps;

  if (asset.type === "photo") {
    try {
      const exif = await exifr.parse(bytes, { gps: true });
      if (exif?.DateTimeOriginal instanceof Date) capturedAt = exif.DateTimeOriginal.toISOString();
      else if (typeof exif?.DateTimeOriginal === "string") capturedAt = new Date(exif.DateTimeOriginal).toISOString();
      if (typeof exif?.latitude === "number" && typeof exif?.longitude === "number") {
        gps = { lat: exif.latitude, lon: exif.longitude };
      }
    } catch {
      // Capture date falls back to upload date.
    }
    try {
      const meta = await sharp(bytes, { failOn: "none" }).metadata();
      width = meta.width ?? width;
      height = meta.height ?? height;
    } catch {
      // Dimensions stay unknown until a later retry.
    }
  }

  const backupStatus = await headBackup(asset.originalKey);
  const updated = { ...asset, capturedAt, width, height, durationSec, gps, backupStatus };
  await putAsset(updated);
  return { assetId, type: asset.type, capturedAt };
}

async function processImage(assetId: string) {
  const asset = await requireAsset(assetId);
  const bytes = await getOriginal(asset.originalKey);
  const keys = derivedKeys(assetId);
  const image = sharp(bytes, { failOn: "none" }).rotate();
  const thumb = await image.clone().resize({ width: 400, height: 400, fit: "inside" }).webp({ quality: 72 }).toBuffer();
  const preview = await image.clone().resize({ width: 1600, height: 1600, fit: "inside" }).webp({ quality: 82 }).toBuffer();
  await putDerived(keys.thumb, thumb, "image/webp");
  await putDerived(keys.preview, preview, "image/webp");
  const meta = await sharp(bytes, { failOn: "none" }).metadata();
  await putAsset({ ...asset, width: meta.width ?? asset.width, height: meta.height ?? asset.height });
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
    // Poster may use a MediaConvert suffix; processing can retry.
    const alt = await getDerived(`derived/${assetId}/poster.0000000.jpg`).catch(() => null);
    if (alt) {
      await putDerived(keys.poster, alt, "image/jpeg");
      const thumb = await sharp(alt).resize({ width: 400, height: 400, fit: "inside" }).webp({ quality: 72 }).toBuffer();
      await putDerived(keys.thumb, thumb, "image/webp");
    }
  }
  const backupStatus = await headBackup(asset.originalKey);
  await putAsset({ ...asset, backupStatus });
  return { assetId, type: "video" as AssetType };
}

async function markReady(assetId: string) {
  const asset = await requireAsset(assetId);
  const backupStatus = await headBackup(asset.originalKey);
  await putAsset({
    ...asset,
    status: "ready",
    backupStatus,
    enrichStatus: "disabled",
  });
  return { assetId, status: "ready" };
}

async function markNeedsAttention(assetId: string) {
  const asset = await getAsset(assetId);
  if (!asset) return { assetId, status: "needs_attention" };
  await putAsset({ ...asset, status: "needs_attention" });
  return { assetId, status: "needs_attention" };
}

async function getAsset(id: string): Promise<Asset | null> {
  const result = await doc.send(new GetCommand({ TableName: tableName, Key: { pk: `ASSET#${id}`, sk: "META" } }));
  return (result.Item as Asset | undefined) ?? null;
}

async function requireAsset(id: string): Promise<Asset> {
  const asset = await getAsset(id);
  if (!asset) throw new Error(`Asset ${id} not found`);
  return asset;
}

async function putAsset(asset: Asset): Promise<void> {
  const scope = asset.deletedAt ? "TRASH" : "LIVE";
  const capturedSk = `${asset.capturedAt}#${asset.id}`;
  const uploadedSk = `${asset.uploadedAt}#${asset.id}`;
  const partitions = [`${scope}#ALL`, `${scope}#${asset.type}`];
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
      ],
    }),
  );
}

async function getOriginal(key: string): Promise<Buffer> {
  const result = await s3.send(new GetObjectCommand({ Bucket: originalsBucket, Key: key }));
  return Buffer.from(await result.Body!.transformToByteArray());
}

async function getDerived(key: string): Promise<Buffer> {
  const result = await s3.send(new GetObjectCommand({ Bucket: derivedBucket, Key: key }));
  return Buffer.from(await result.Body!.transformToByteArray());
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
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { PART_SIZE_BYTES } from "@photovault/shared";

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface ObjectStore {
  createMultipart(key: string, contentType: string): Promise<{ uploadId: string }>;
  signPart(key: string, uploadId: string, partNumber: number): Promise<string>;
  listParts(key: string, uploadId: string): Promise<CompletedPart[]>;
  completeMultipart(key: string, uploadId: string, parts: CompletedPart[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  presignGet(key: string, expiresSeconds?: number): Promise<string>;
  presignDerivedGet(key: string, expiresSeconds?: number): Promise<string>;
  exists(key: string): Promise<boolean>;
  /** Erases an asset's original and everything generated from it, including old versions. Cannot be undone. */
  purge(assetId: string, originalKey: string): Promise<void>;
  getBytes?(key: string): Promise<Buffer | null>;
  putBytes?(key: string, body: Buffer, contentType: string): Promise<void>;
  putPartBytes?(uploadId: string, partNumber: number, body: Buffer): Promise<string>;
}

const derivedPrefix = (assetId: string) => `derived/${assetId}/`;

/** The last check before anything is erased: the key has to belong to this asset. */
function assertOwnKey(assetId: string, key: string): void {
  if (!/^[\w-]{8,}$/.test(assetId) || !key.startsWith("originals/") || !key.includes(`/${assetId}.`)) {
    throw new Error("Refusing to delete a file that does not belong to this item");
  }
}

export class AwsObjectStore implements ObjectStore {
  constructor(
    private readonly bucket: string,
    private readonly client = new S3Client({}),
    private readonly derivedBucket = "",
  ) {}

  async createMultipart(key: string, contentType: string): Promise<{ uploadId: string }> {
    const result = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!result.UploadId) throw new Error("S3 did not return an upload id");
    return { uploadId: result.UploadId };
  }

  async signPart(key: string, uploadId: string, partNumber: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: 60 * 30 },
    );
  }

  async listParts(key: string, uploadId: string): Promise<CompletedPart[]> {
    const result = await this.client.send(
      new ListPartsCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
    );
    return (result.Parts ?? []).map((part) => ({
      partNumber: part.PartNumber ?? 0,
      etag: part.ETag ?? "",
    }));
  }

  async completeMultipart(key: string, uploadId: string, parts: CompletedPart[]): Promise<void> {
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        IfNoneMatch: "*",
        MultipartUpload: {
          Parts: parts
            .slice()
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((part) => ({ ETag: part.etag, PartNumber: part.partNumber })),
        },
      }),
    );
  }

  async abortMultipart(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
    );
  }

  async presignGet(key: string, expiresSeconds = 60): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: expiresSeconds },
    );
  }

  async presignDerivedGet(key: string, expiresSeconds = 300): Promise<string> {
    if (!this.derivedBucket) throw new Error("Derived bucket is not configured");
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.derivedBucket, Key: key }),
      { expiresIn: expiresSeconds },
    );
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  async purge(assetId: string, originalKey: string): Promise<void> {
    assertOwnKey(assetId, originalKey);
    if (!this.derivedBucket) throw new Error("Derived bucket is not configured");
    // The original goes last, so a failure part way through still leaves the photo itself.
    await this.eraseVersions(this.derivedBucket, derivedPrefix(assetId), () => true);
    await this.eraseVersions(this.bucket, originalKey, (key) => key === originalKey);
  }

  private async eraseVersions(bucket: string, prefix: string, matches: (key: string) => boolean): Promise<void> {
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    do {
      const page = await this.client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix, KeyMarker, VersionIdMarker }));
      const Objects = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]
        .filter((item) => item.Key && item.VersionId && matches(item.Key))
        .map(({ Key, VersionId }) => ({ Key, VersionId }));
      if (Objects.length) {
        const result = await this.client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects, Quiet: true } }));
        // S3 reports per-file failures in a successful response.
        if (result.Errors?.length) throw new Error(`Could not delete stored files (${result.Errors[0].Code ?? "unknown error"})`);
      }
      KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      VersionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
    } while (KeyMarker);
  }
}

export class MemoryObjectStore implements ObjectStore {
  objects = new Map<string, { contentType: string; parts: Map<number, string>; bodies: Map<number, Buffer> }>();
  completed = new Set<string>();
  files = new Map<string, { body: Buffer; contentType: string }>();
  publicBase = "";

  async createMultipart(key: string, contentType: string): Promise<{ uploadId: string }> {
    if (this.completed.has(key)) {
      const error = new Error("PreconditionFailed");
      (error as { name: string }).name = "PreconditionFailed";
      throw error;
    }
    const uploadId = `mem-${key}`;
    this.objects.set(uploadId, { contentType, parts: new Map(), bodies: new Map() });
    return { uploadId };
  }

  async signPart(key: string, uploadId: string, partNumber: number): Promise<string> {
    if (this.publicBase) {
      return `${this.publicBase.replace(/\/+$/, "")}/local-upload/${encodeURIComponent(uploadId)}/${partNumber}`;
    }
    return `memory://upload/${encodeURIComponent(key)}/${uploadId}/${partNumber}`;
  }

  async putPartBytes(uploadId: string, partNumber: number, body: Buffer): Promise<string> {
    const upload = this.objects.get(uploadId);
    if (!upload) throw new Error("Unknown upload");
    const etag = `"local-${body.length}-${partNumber}"`;
    upload.parts.set(partNumber, etag);
    upload.bodies.set(partNumber, body);
    return etag;
  }

  async listParts(_key: string, uploadId: string): Promise<CompletedPart[]> {
    const upload = this.objects.get(uploadId);
    if (!upload) return [];
    return [...upload.parts.entries()].map(([partNumber, etag]) => ({ partNumber, etag }));
  }

  async completeMultipart(key: string, uploadId: string, parts: CompletedPart[]): Promise<void> {
    if (this.completed.has(key)) {
      const error = new Error("PreconditionFailed");
      (error as { name: string }).name = "PreconditionFailed";
      throw error;
    }
    const upload = this.objects.get(uploadId);
    if (!upload) throw new Error("Unknown upload");
    for (const part of parts) upload.parts.set(part.partNumber, part.etag);
    const ordered = [...upload.bodies.entries()].sort((a, b) => a[0] - b[0]).map(([, body]) => body);
    this.files.set(key, { body: Buffer.concat(ordered), contentType: upload.contentType });
    this.completed.add(key);
  }

  async abortMultipart(_key: string, uploadId: string): Promise<void> {
    this.objects.delete(uploadId);
  }

  async presignGet(key: string): Promise<string> {
    if (this.publicBase) return `${this.publicBase.replace(/\/+$/, "")}/local-media/original/${encodeURIComponent(key)}`;
    return `memory://original/${encodeURIComponent(key)}`;
  }

  async presignDerivedGet(key: string): Promise<string> {
    if (this.publicBase) return `${this.publicBase.replace(/\/+$/, "")}/local-media/derived/${encodeURIComponent(key)}`;
    return `memory://derived/${encodeURIComponent(key)}`;
  }

  async exists(key: string): Promise<boolean> {
    return this.completed.has(key) || this.files.has(key);
  }

  async getBytes(key: string): Promise<Buffer | null> {
    return this.files.get(key)?.body ?? null;
  }

  async putBytes(key: string, body: Buffer, contentType: string): Promise<void> {
    this.files.set(key, { body, contentType });
    this.completed.add(key);
  }

  async purge(assetId: string, originalKey: string): Promise<void> {
    assertOwnKey(assetId, originalKey);
    for (const key of [...this.files.keys(), ...this.completed]) {
      if (key !== originalKey && !key.startsWith(derivedPrefix(assetId))) continue;
      this.files.delete(key);
      this.completed.delete(key);
    }
  }

  getFile(key: string): { body: Buffer; contentType: string } | null {
    return this.files.get(key) ?? null;
  }
}

export function partCount(byteSize: number, partSize = PART_SIZE_BYTES): number {
  return Math.max(1, Math.ceil(byteSize / partSize));
}

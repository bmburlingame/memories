import { PART_SIZE_BYTES } from "@photovault/shared";
import { api } from "./api";
import { sha256File } from "./hash";
import { saveQueueItem, type QueueItem } from "./queue";

async function putPart(url: string, blob: Blob): Promise<string> {
  if (url.startsWith("memory://")) {
    return `"local-${blob.size}"`;
  }
  const response = await fetch(url, { method: "PUT", body: blob });
  if (!response.ok) throw new Error(`Part upload failed (${response.status})`);
  return response.headers.get("etag") ?? `"part-${blob.size}"`;
}

export async function processQueueItem(item: QueueItem, onChange: (item: QueueItem) => void): Promise<QueueItem> {
  const file = item.blob instanceof File ? item.blob : new File([item.blob], item.name, { type: item.type });
  try {
    item.state = "uploading";
    item.percent = Math.max(item.percent, 1);
    onChange({ ...item });
    await saveQueueItem(item);

    const sha256 = item.sha256 ?? (await sha256File(file));
    item.sha256 = sha256;
    const hash = await api.checkHash(sha256);
    if (hash.exists) {
      item.state = "duplicate";
      item.percent = 100;
      onChange({ ...item });
      await saveQueueItem(item);
      return item;
    }

    let uploadId = item.uploadId;
    let parts: { partNumber: number; url: string }[] = [];
    const partSize = PART_SIZE_BYTES;
    if (!uploadId) {
      const started = await api.startUpload({
        sha256,
        fileName: item.name,
        contentType: item.type || "application/octet-stream",
        byteSize: item.size,
      });
      uploadId = started.uploadId;
      item.uploadId = uploadId;
      item.assetId = started.assetId;
      parts = started.parts;
    } else {
      const resumed = await api.resumeParts(uploadId);
      item.completedParts = resumed.uploaded;
      parts = resumed.missing;
    }

    const totalParts = Math.max(1, Math.ceil(item.size / partSize));
    const workers = 3;
    let index = 0;
    const run = async () => {
      while (index < parts.length) {
        const current = parts[index];
        index += 1;
        const start = (current.partNumber - 1) * partSize;
        const blob = file.slice(start, Math.min(item.size, start + partSize));
        const etag = await putPart(current.url, blob);
        item.completedParts = [...item.completedParts.filter((part) => part.partNumber !== current.partNumber), { partNumber: current.partNumber, etag }];
        item.percent = Math.round((item.completedParts.length / totalParts) * 100);
        onChange({ ...item });
        await saveQueueItem(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, Math.max(parts.length, 1)) }, run));

    await api.completeUpload(uploadId, item.completedParts);
    item.state = "saved";
    item.percent = 100;
    onChange({ ...item });
    await saveQueueItem(item);
    return item;
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 409) {
      item.state = "duplicate";
      item.percent = 100;
    } else {
      item.state = "failed";
      item.error = error instanceof Error ? error.message : "Upload failed";
    }
    onChange({ ...item });
    await saveQueueItem(item);
    return item;
  }
}

import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import { api } from "./api";
import { PART_SIZE_BYTES } from "./config";
import { getDeviceId } from "./device-uploads";

export type UploadState = "waiting" | "uploading" | "saved" | "duplicate" | "failed";

export interface UploadItem {
  id: string;
  name: string;
  uri: string;
  type: string;
  size: number;
  state: UploadState;
  percent: number;
  /** Name and time as the phone's library lists them, used to recognize this file later. */
  libraryName?: string;
  takenAt?: number;
  error?: string;
}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function uploadLocalFile(item: UploadItem, onChange: (item: UploadItem) => void): Promise<UploadItem> {
  const next = { ...item, state: "uploading" as const, percent: 1, error: undefined };
  onChange(next);
  try {
    const file = new File(item.uri);
    const bytes = await file.arrayBuffer();
    const size = bytes.byteLength;
    next.size = size;
    const sha256 = hex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes));
    const deviceId = await getDeviceId().catch(() => null);
    const started = await api.startUpload({
      sha256,
      fileName: item.name,
      contentType: item.type || "application/octet-stream",
      byteSize: size,
      device: deviceId ? { id: deviceId, fileName: item.libraryName || item.name, takenAt: item.takenAt ?? 0 } : undefined,
    });

    const completed: { partNumber: number; etag: string }[] = [];
    for (const part of started.parts) {
      const start = (part.partNumber - 1) * PART_SIZE_BYTES;
      const chunk = bytes.slice(start, Math.min(size, start + PART_SIZE_BYTES));
      const response = await fetch(part.url, { method: "PUT", body: chunk });
      if (!response.ok) throw new Error(`Part upload failed (${response.status})`);
      completed.push({
        partNumber: part.partNumber,
        etag: response.headers.get("etag") ?? `"part-${part.partNumber}"`,
      });
      next.percent = Math.round((completed.length / started.parts.length) * 100);
      onChange({ ...next });
    }

    const finished = await api.completeUpload(started.uploadId, completed);
    const saved = { ...next, state: finished.duplicate ? "duplicate" as const : "saved" as const, percent: 100 };
    onChange(saved);
    return saved;
  } catch (error) {
    const status = (error as { status?: number }).status;
    const failed = {
      ...next,
      state: status === 409 ? "duplicate" as const : "failed" as const,
      error: error instanceof Error ? error.message : "Upload failed",
      percent: status === 409 ? 100 : next.percent,
    };
    onChange(failed);
    return failed;
  }
}

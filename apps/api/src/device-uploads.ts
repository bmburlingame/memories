import type { RowStore } from "@photovault/shared";

/** A file as one phone knows it. Phones reuse names like IMG_0001, so the time it was taken tells those apart. */
export interface DeviceFile {
  deviceId: string;
  fileName: string;
  takenAt: number | null;
}

const MAX_NAME = 200;

export function parseDeviceFile(input: unknown): DeviceFile | null {
  const value = (input ?? {}) as { id?: unknown; fileName?: unknown; takenAt?: unknown };
  const deviceId = String(value.id ?? "");
  const fileName = String(value.fileName ?? "").trim().toLowerCase().slice(0, MAX_NAME);
  if (!isDeviceId(deviceId) || !fileName) return null;
  const takenAt = Math.round(Number(value.takenAt));
  return { deviceId, fileName, takenAt: Number.isFinite(takenAt) && takenAt > 0 ? takenAt : null };
}

export function isDeviceId(value: string): boolean {
  return /^[\w-]{8,64}$/.test(value);
}

/** Remembers which files each device has already put in the vault. */
export class DeviceUploads {
  constructor(private readonly rows: RowStore) {}

  async record(file: DeviceFile, assetId: string): Promise<void> {
    const pk = `DEVICE#${file.deviceId}`;
    const sk = `FILE#${file.fileName}#${file.takenAt ?? ""}`;
    // The second row finds the first again when the photo is deleted forever.
    await this.rows.put({ pk: `UPLOADED#${assetId}`, sk: `${pk}#${sk}`, devicePk: pk, deviceSk: sk });
    await this.rows.put({ pk, sk, fileName: file.fileName, takenAt: file.takenAt, assetId });
  }

  async list(deviceId: string): Promise<{ fileName: string; takenAt: number | null }[]> {
    const rows = await this.rows.query(`DEVICE#${deviceId}`);
    return rows.map((row) => ({ fileName: String(row.fileName), takenAt: (row.takenAt as number | null) ?? null }));
  }

  async forgetAsset(assetId: string): Promise<void> {
    for (const row of await this.rows.query(`UPLOADED#${assetId}`)) {
      const file = await this.rows.get(String(row.devicePk), String(row.deviceSk));
      if (file?.assetId === assetId) await this.rows.delete(file.pk, file.sk);
      await this.rows.delete(row.pk, row.sk);
    }
  }
}

import { scanSearchText, type Asset, type ScanResult } from "@photovault/shared";
import { localDevScan } from "./local-scan.js";
import { rekognitionScan } from "./rekognition-scan.js";

export function enrichEnabled(): boolean {
  return (process.env.ENABLE_ENRICH ?? "true") !== "false";
}

export async function scanAsset(options: {
  asset: Asset;
  bytes: Buffer | null;
  derivedBucket: string;
  scanKey: string | null;
}): Promise<ScanResult> {
  if (!enrichEnabled()) {
    return { status: "skipped", labels: [], objects: [], text: [], note: "AI scan is disabled." };
  }

  const forceLocal = process.env.SCAN_MODE === "local" || !process.env.AWS_EXECUTION_ENV;
  if (!forceLocal && options.scanKey && options.derivedBucket) {
    try {
      return await rekognitionScan(options.derivedBucket, options.scanKey);
    } catch (error) {
      const failed: ScanResult = {
        status: "failed",
        source: "rekognition",
        scannedAt: new Date().toISOString(),
        labels: [],
        objects: [],
        text: [],
        error: error instanceof Error ? error.message : "Rekognition scan failed",
      };
      if (process.env.SCAN_FALLBACK === "local") {
        const local = await localDevScan(options.asset, options.bytes);
        return { ...local, error: failed.error, note: `${local.note} Rekognition failed: ${failed.error}` };
      }
      return failed;
    }
  }

  return localDevScan(options.asset, options.bytes);
}

export function applyScan(asset: Asset, scan: ScanResult): Asset {
  return {
    ...asset,
    scan,
    enrichStatus: scan.status,
    searchText: scanSearchText(scan, asset.fileName),
  };
}

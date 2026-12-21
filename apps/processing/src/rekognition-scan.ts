import { DetectLabelsCommand, DetectTextCommand, RekognitionClient } from "@aws-sdk/client-rekognition";
import { emptyScan, type ScanLabel, type ScanResult, type ScanText } from "@photovault/shared";

const rekognition = new RekognitionClient({});

function asLabel(name: string | undefined, confidence: number | undefined, parents?: string[]): ScanLabel | null {
  if (!name) return null;
  return { name, confidence: Number(confidence ?? 0), ...(parents?.length ? { parents } : {}) };
}

export async function rekognitionScan(bucket: string, key: string): Promise<ScanResult> {
  const image = { S3Object: { Bucket: bucket, Name: key } };
  const [labelsResult, textResult] = await Promise.all([
    rekognition.send(new DetectLabelsCommand({ Image: image, MaxLabels: 25, MinConfidence: 70 })),
    rekognition.send(new DetectTextCommand({ Image: image })),
  ]);

  const labels: ScanLabel[] = [];
  const objects: ScanLabel[] = [];
  for (const item of labelsResult.Labels ?? []) {
    const mapped = asLabel(item.Name, item.Confidence, item.Parents?.map((parent) => parent.Name ?? "").filter(Boolean));
    if (!mapped) continue;
    labels.push(mapped);
    if ((item.Instances?.length ?? 0) > 0) objects.push(mapped);
  }

  const text: ScanText[] = (textResult.TextDetections ?? [])
    .filter((item) => item.Type === "LINE" && item.DetectedText)
    .map((item) => ({ text: String(item.DetectedText), confidence: Number(item.Confidence ?? 0) }));

  return {
    ...emptyScan("ready"),
    status: "ready",
    source: "rekognition",
    scannedAt: new Date().toISOString(),
    labels,
    objects,
    text,
  };
}

import sharp from "sharp";

export async function differenceHash(bytes: Buffer): Promise<string> {
  const { data, info } = await sharp(bytes, { failOn: "none" })
    .rotate()
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let bits = "";
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width - 1; x += 1) {
      const left = data[y * info.width + x] ?? 0;
      const right = data[y * info.width + x + 1] ?? 0;
      bits += left < right ? "1" : "0";
    }
  }
  return BigInt(`0b${bits || "0"}`).toString(16).padStart(16, "0");
}

export function hammingDistance(left: string, right: string): number {
  try {
    let value = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
    let count = 0;
    while (value > 0n) {
      count += Number(value & 1n);
      value >>= 1n;
    }
    return count;
  } catch {
    return 64;
  }
}

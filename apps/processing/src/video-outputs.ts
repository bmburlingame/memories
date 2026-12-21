/**
 * MediaConvert names each file after the source: "<source name><modifier>.<ext>", and numbers
 * frame captures. The app reads proxy.mp4 and poster.jpg, so these are copied to those names.
 */
export function mediaConvertOutputs(assetId: string, originalKey: string): { proxy: string; poster: string } {
  const source = (originalKey.split("/").pop() ?? assetId).replace(/\.[^.]*$/, "");
  const prefix = `derived/${assetId}/${source}`;
  return { proxy: `${prefix}proxy.mp4`, poster: `${prefix}poster.0000000.jpg` };
}

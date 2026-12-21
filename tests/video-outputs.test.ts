import { describe, expect, it } from "vitest";
import { originalKey } from "@photovault/shared";
import { mediaConvertOutputs } from "../apps/processing/src/video-outputs.js";

describe("MediaConvert output names", () => {
  it("matches the names MediaConvert writes for an uploaded video", () => {
    const key = originalKey("abc-123", "MOV", new Date("2026-12-21T00:00:00Z"));
    expect(mediaConvertOutputs("abc-123", key)).toEqual({
      proxy: "derived/abc-123/abc-123proxy.mp4",
      poster: "derived/abc-123/abc-123poster.0000000.jpg",
    });
  });
});

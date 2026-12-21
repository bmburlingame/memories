import { describe, expect, it } from "vitest";
import { mediaUrl, tilePlaceholderLabel, tileStillUrl, type AssetView } from "../apps/mobile/src/types.ts";

function asset(overrides: Partial<AssetView> = {}): AssetView {
  return {
    id: "photo-1",
    type: "photo",
    capturedAt: "2026-12-20T02:23:26.638Z",
    uploadedAt: "2026-12-20T02:23:26.638Z",
    durationSec: null,
    status: "ready",
    deletedAt: null,
    byteSize: 1200,
    fileName: "IMG_5402.HEIC",
    backupStatus: "pending",
    thumbUrl: "https://media.example/derived/photo-1/thumb.webp",
    previewUrl: "https://media.example/derived/photo-1/preview.webp",
    proxyUrl: null,
    posterUrl: null,
    signedThumbUrl: "https://signed.example/thumb.webp",
    signedPreviewUrl: "https://signed.example/preview.webp",
    ...overrides,
  };
}

describe("mobile media URLs", () => {
  it("uses signed URLs and ignores CloudFront cookie URLs", () => {
    expect(mediaUrl(asset(), "thumb")).toBe("https://signed.example/thumb.webp");
    expect(mediaUrl(asset({ signedThumbUrl: null }), "thumb")).toBeNull();
  });

  it("explains processing, failed, and missing previews", () => {
    expect(tilePlaceholderLabel(asset({ status: "processing", signedThumbUrl: null }))).toBe("Processing");
    expect(tilePlaceholderLabel(asset({ status: "needs_attention", signedThumbUrl: null }))).toBe("Needs attention");
    expect(tilePlaceholderLabel(asset({ signedThumbUrl: null }))).toBe("Preview unavailable");
    expect(tilePlaceholderLabel(asset(), true)).toBe("Preview unavailable");
    expect(tilePlaceholderLabel(asset())).toBeNull();
  });

  it("uses a video poster and proxy when a still thumb is missing", () => {
    const video = asset({
      id: "video-1",
      type: "video",
      fileName: "IMG_0007.MOV",
      thumbUrl: null,
      previewUrl: null,
      posterUrl: "https://media.example/derived/video-1/poster.jpg",
      proxyUrl: "https://media.example/derived/video-1/proxy.mp4",
      signedThumbUrl: null,
      signedPreviewUrl: null,
      signedPosterUrl: "https://signed.example/poster.jpg",
      signedProxyUrl: "https://signed.example/proxy.mp4",
    });
    expect(tileStillUrl(video)).toBe("https://signed.example/poster.jpg");
    expect(tilePlaceholderLabel(video)).toBeNull();
    expect(tilePlaceholderLabel(asset({ type: "video", signedThumbUrl: null, signedPosterUrl: null, signedProxyUrl: null }))).toBe("Preview unavailable");
  });
});

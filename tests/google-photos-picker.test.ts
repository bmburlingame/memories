import { describe, expect, it } from "vitest";
import {
  downloadUrlForPickedMedia,
  fileFromPickerDownload,
  googlePhotosConfigured,
  isAllowedGoogleMediaUrl,
  parseGoogleDurationSeconds,
  parseOAuthRedirect,
  pickerLaunchUri,
  queueDraftFromPickedMedia,
} from "../apps/web/src/google-photos.ts";
import { isAllowedGoogleMediaUrl as apiAllowsMediaUrl } from "../apps/api/src/google-photos-media.ts";
import { queueItemFromFile } from "../apps/web/src/queue.ts";

describe("Google Photos picker mapping", () => {
  it("maps a picked photo onto a queue-ready file draft", () => {
    const item = {
      id: "media-1",
      type: "PHOTO",
      mediaFile: {
        baseUrl: "https://lh3.googleusercontent.com/p/abc",
        mimeType: "image/jpeg",
        filename: "lake.jpg",
      },
    };
    expect(downloadUrlForPickedMedia(item)).toBe("https://lh3.googleusercontent.com/p/abc=d");
    expect(queueDraftFromPickedMedia(item, 2048)).toEqual({ name: "lake.jpg", type: "image/jpeg", size: 2048 });

    const file = fileFromPickerDownload(item, new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    const queued = queueItemFromFile(file);
    expect(queued.name).toBe("lake.jpg");
    expect(queued.type).toBe("image/jpeg");
    expect(queued.state).toBe("waiting");
    expect(queued.size).toBe(3);
  });

  it("uses the video download suffix and keeps the original filename", () => {
    const item = {
      id: "media-2",
      type: "VIDEO",
      mediaFile: {
        baseUrl: "https://lh3.googleusercontent.com/p/vid",
        mimeType: "video/mp4",
        filename: "clip.mp4",
      },
    };
    expect(downloadUrlForPickedMedia(item)).toBe("https://lh3.googleusercontent.com/p/vid=dv");
    expect(pickerLaunchUri("https://photos.google.com/picker/xyz")).toBe("https://photos.google.com/picker/xyz/autoclose");
  });

  it("parses OAuth redirect tokens and Google polling durations", () => {
    expect(parseOAuthRedirect("http://localhost:5174/upload#access_token=tok&expires_in=3599&state=photovault-google-photos")).toEqual({
      accessToken: "tok",
      error: undefined,
      state: "photovault-google-photos",
      expiresIn: 3599,
    });
    expect(parseGoogleDurationSeconds("3.5s", 2)).toBe(3.5);
    expect(googlePhotosConfigured("")).toBe(false);
    expect(googlePhotosConfigured("abc.apps.googleusercontent.com")).toBe(true);
  });

  it("allows only https googleusercontent media URLs", () => {
    expect(isAllowedGoogleMediaUrl("https://lh3.googleusercontent.com/p/abc=d")).toBe(true);
    expect(apiAllowsMediaUrl("https://evil.example/steal")).toBe(false);
    expect(isAllowedGoogleMediaUrl("http://lh3.googleusercontent.com/p/abc=d")).toBe(false);
  });
});

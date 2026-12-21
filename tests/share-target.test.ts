import { describe, expect, it } from "vitest";
import { collectSharedFiles, filesFromShareFormData, isShareableMedia, shareTargetRedirectPath } from "../apps/web/src/share-target.ts";

describe("share target payload parsing", () => {
  it("keeps image and video files from the media field", () => {
    const photo = new File([new Uint8Array([1, 2, 3])], "IMG_1.jpg", { type: "image/jpeg" });
    const video = new File([new Uint8Array([4, 5])], "clip.mp4", { type: "video/mp4" });
    const note = new File([new Uint8Array([6])], "notes.txt", { type: "text/plain" });
    const form = new FormData();
    form.append("media", photo);
    form.append("media", video);
    form.append("media", note);
    form.append("title", "Holiday");

    const files = filesFromShareFormData(form);
    expect(files.map((file) => file.name)).toEqual(["IMG_1.jpg", "clip.mp4"]);
    expect(shareTargetRedirectPath()).toBe("/upload?from=share");
  });

  it("accepts HEIC files that arrive without a MIME type", () => {
    expect(isShareableMedia({ name: "IMG_9.HEIC", type: "", size: 12 })).toBe(true);
    const heic = new File([new Uint8Array([9])], "IMG_9.HEIC", { type: "" });
    expect(collectSharedFiles([heic, "caption"]).map((file) => file.name)).toEqual(["IMG_9.HEIC"]);
  });
});

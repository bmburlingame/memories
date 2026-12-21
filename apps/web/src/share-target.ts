export const SHARE_TARGET_PATH = "/share-target";
export const SHARE_TARGET_FIELD = "media";
export const SHARE_DB_NAME = "photovault-uploads";
export const SHARE_DB_VERSION = 2;
export const SHARE_STORE = "share-inbox";
export const QUEUE_STORE = "queue";

const MEDIA_EXT = /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp|3gp|m4v|mov|mp4|mpeg|mpg|webm)$/i;

export interface ShareFileLike {
  name: string;
  type: string;
  size: number;
}

export function isShareableMedia(file: ShareFileLike): boolean {
  if (file.type.startsWith("image/") || file.type.startsWith("video/")) return true;
  if (!file.type && MEDIA_EXT.test(file.name)) return true;
  return MEDIA_EXT.test(file.name);
}

export function collectSharedFiles(entries: Iterable<FormDataEntryValue>): File[] {
  const files: File[] = [];
  for (const entry of entries) {
    if (typeof entry === "string") continue;
    if (!isShareableMedia(entry)) continue;
    files.push(entry);
  }
  return files;
}

export function filesFromShareFormData(formData: FormData, fieldName = SHARE_TARGET_FIELD): File[] {
  const named = collectSharedFiles(formData.getAll(fieldName));
  if (named.length) return named;
  const extras: FormDataEntryValue[] = [];
  for (const [, value] of formData.entries()) extras.push(value);
  return collectSharedFiles(extras);
}

export function shareTargetRedirectPath(): string {
  return "/upload?from=share";
}

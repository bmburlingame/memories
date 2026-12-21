import { createVideoPlayer, type VideoPlayer, type VideoThumbnail } from "expo-video";

const THUMB_CONCURRENCY = 2;
const READY_TIMEOUT_MS = 8000;
const thumbCache = new Map<string, VideoThumbnail | undefined>();
const thumbInflight = new Map<string, Promise<VideoThumbnail | undefined>>();
let thumbActive = 0;
const thumbWaiters: (() => void)[] = [];

async function withThumbSlot<T>(work: () => Promise<T>): Promise<T> {
  while (thumbActive >= THUMB_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      thumbWaiters.push(resolve);
    });
  }
  thumbActive += 1;
  try {
    return await work();
  } finally {
    thumbActive -= 1;
    thumbWaiters.shift()?.();
  }
}

function waitForPlayerReady(player: VideoPlayer): Promise<void> {
  if (player.status === "readyToPlay") return Promise.resolve();
  if (player.status === "error") return Promise.reject(new Error("Video failed to load"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      subscription.remove();
      reject(new Error("Video thumbnail timed out"));
    }, READY_TIMEOUT_MS);
    const subscription = player.addListener("statusChange", ({ status, error }) => {
      if (status === "readyToPlay") {
        clearTimeout(timer);
        subscription.remove();
        resolve();
      } else if (status === "error") {
        clearTimeout(timer);
        subscription.remove();
        reject(new Error(error?.message ?? "Video failed to load"));
      }
    });
  });
}

async function captureVideoThumbnail(uri: string): Promise<VideoThumbnail | undefined> {
  const player = createVideoPlayer(uri);
  player.muted = true;
  try {
    await waitForPlayerReady(player);
    const [thumbnail] = await player.generateThumbnailsAsync(0.1, { maxWidth: 480, maxHeight: 480 });
    return thumbnail;
  } catch {
    return undefined;
  } finally {
    player.release();
  }
}

// Keyed by asset rather than URL, because signed URLs change on every request.
export function peekVideoThumbnail(key: string): VideoThumbnail | undefined {
  return thumbCache.get(key);
}

export function hasResolvedVideoThumbnail(key: string): boolean {
  return thumbCache.has(key);
}

export async function resolveVideoThumbnail(key: string, uri: string): Promise<VideoThumbnail | undefined> {
  if (thumbCache.has(key)) return thumbCache.get(key);
  const pending = thumbInflight.get(key);
  if (pending) return pending;
  const request = withThumbSlot(() => captureVideoThumbnail(uri)).then((thumbnail) => {
    thumbCache.set(key, thumbnail);
    thumbInflight.delete(key);
    return thumbnail;
  });
  thumbInflight.set(key, request);
  return request;
}

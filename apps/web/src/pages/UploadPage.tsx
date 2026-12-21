import { useEffect, useRef, useState } from "react";
import { config } from "../config";
import { consumeGoogleRedirect, requestGooglePhotosToken } from "../google-oauth";
import {
  GOOGLE_PHOTOS_SESSION_KEY,
  createPickerSession,
  deletePickerSession,
  downloadPickedMedia,
  getPickerSession,
  googlePhotosConfigured,
  listPickedMedia,
  parseGoogleDurationSeconds,
  pickerLaunchUri,
  readStoredToken,
  videoNeedsProcessingWait,
  type PickedMediaItem,
  type PickerSessionState,
} from "../google-photos";
import { loadQueue, queueItemFromFile, saveQueueItem, takeShareInboxFiles, type QueueItem } from "../queue";
import { processQueueItem } from "../upload";

function formatSize(bytes: number) {
  if (bytes > 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function readPickerSession(): PickerSessionState | null {
  const raw = sessionStorage.getItem(GOOGLE_PHOTOS_SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PickerSessionState;
  } catch {
    return null;
  }
}

function writePickerSession(session: PickerSessionState | null) {
  if (!session) sessionStorage.removeItem(GOOGLE_PHOTOS_SESSION_KEY);
  else sessionStorage.setItem(GOOGLE_PHOTOS_SESSION_KEY, JSON.stringify(session));
}

async function proxyGoogleMedia(url: string, accessToken: string): Promise<Blob> {
  const response = await fetch(`${config.apiBase}/google-photos/media`, {
    method: "POST",
    credentials: "include",
    headers: {
      "content-type": "application/json",
      "x-google-access-token": accessToken,
    },
    body: JSON.stringify({ url }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `Google Photos download failed (${response.status})`);
  }
  return response.blob();
}

async function waitForVideo(item: PickedMediaItem): Promise<void> {
  if (!videoNeedsProcessingWait(item)) return;
  await new Promise((resolve) => setTimeout(resolve, 1500));
}

export function UploadPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [googleNotice, setGoogleNotice] = useState("");
  const [googleBusy, setGoogleBusy] = useState(false);
  const [pickerUri, setPickerUri] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const running = useRef(false);
  const picking = useRef(false);
  const configured = googlePhotosConfigured(config.googlePhotosClientId);

  function upsert(next: QueueItem) {
    setItems((current) => {
      const others = current.filter((item) => item.id !== next.id);
      return [next, ...others];
    });
  }

  async function pump(queue: QueueItem[]) {
    if (running.current) return;
    running.current = true;
    try {
      for (const item of queue) {
        if (item.state === "waiting" || item.state === "uploading" || (item.state === "failed" && item.size > 0)) {
          await processQueueItem(item, upsert);
        }
      }
    } finally {
      running.current = false;
    }
  }

  async function addFiles(fileList: FileList | File[]) {
    const files = [...fileList];
    const created: QueueItem[] = [];
    for (const file of files) {
      const item = queueItemFromFile(file);
      await saveQueueItem(item);
      created.push(item);
    }
    setItems((current) => [...created, ...current]);
    pump(created).catch(() => undefined);
  }

  async function enqueueFailedDownload(name: string, type: string, error: string) {
    const item: QueueItem = {
      id: crypto.randomUUID(),
      name,
      size: 0,
      type,
      state: "failed",
      percent: 0,
      error,
      completedParts: [],
      blob: new Blob(),
    };
    await saveQueueItem(item);
    upsert(item);
  }

  async function finishPicking(accessToken: string, sessionId: string) {
    setGoogleNotice("Downloading from Google Photos…");
    const picked = await listPickedMedia(accessToken, sessionId);
    const files: File[] = [];
    for (const [index, item] of picked.entries()) {
      const draftName = item.mediaFile?.filename || `Google Photos item ${index + 1}`;
      setGoogleNotice(`Downloading ${index + 1} of ${picked.length} from Google Photos…`);
      try {
        await waitForVideo(item);
        files.push(await downloadPickedMedia(item, accessToken, proxyGoogleMedia));
      } catch (error) {
        await enqueueFailedDownload(
          draftName,
          item.mediaFile?.mimeType || "",
          error instanceof Error ? error.message : "Google Photos download failed",
        );
      }
    }
    await deletePickerSession(accessToken, sessionId);
    writePickerSession(null);
    setPickerUri("");
    if (files.length) await addFiles(files);
    setGoogleNotice(
      files.length
        ? ""
        : picked.length
          ? "Google Photos downloads failed. Check the connection and try again."
          : "No photos or videos were selected.",
    );
  }

  async function pollPickerSession(accessToken: string, session: PickerSessionState) {
    if (picking.current) return;
    picking.current = true;
    setGoogleBusy(true);
    setPickerUri(pickerLaunchUri(session.pickerUri));
    try {
      const started = Date.now();
      let timeoutMs = 10 * 60 * 1000;
      while (Date.now() - started < timeoutMs) {
        const current = await getPickerSession(accessToken, session.sessionId);
        const timeoutSeconds = parseGoogleDurationSeconds(current.pollingConfig?.timeoutIn, timeoutMs / 1000);
        if (timeoutSeconds > 0) timeoutMs = timeoutSeconds * 1000;
        if (current.mediaItemsSet) {
          await finishPicking(accessToken, session.sessionId);
          return;
        }
        const waitMs = Math.max(1000, parseGoogleDurationSeconds(current.pollingConfig?.pollInterval, 2) * 1000);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      await deletePickerSession(accessToken, session.sessionId);
      writePickerSession(null);
      setPickerUri("");
      setGoogleNotice("Google Photos selection timed out. Tap Google Photos to try again.");
    } catch (error) {
      setGoogleNotice(error instanceof Error ? error.message : "Google Photos picking failed");
    } finally {
      picking.current = false;
      setGoogleBusy(false);
    }
  }

  async function beginPicker(accessToken: string) {
    const created = await createPickerSession(accessToken);
    const session = { sessionId: created.id, pickerUri: created.pickerUri, startedAt: Date.now() };
    writePickerSession(session);
    const launch = pickerLaunchUri(created.pickerUri);
    setPickerUri(launch);
    window.open(launch, "photovault-google-photos");
    await pollPickerSession(accessToken, session);
  }

  async function startGooglePhotos() {
    if (!configured) {
      setGoogleNotice("Google Photos setup is not configured yet. Local file upload still works.");
      return;
    }
    setGoogleNotice("");
    setGoogleBusy(true);
    try {
      const stored = readStoredToken(sessionStorage);
      const token = stored ?? await requestGooglePhotosToken(config.googlePhotosClientId);
      await beginPicker(token.accessToken);
    } catch (error) {
      setGoogleBusy(false);
      setGoogleNotice(error instanceof Error ? error.message : "Google Photos could not start");
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadQueue();
      const shared = await takeShareInboxFiles();
      if (cancelled) return;
      setItems(stored);
      if (shared.length) await addFiles(shared);
      else pump(stored).catch(() => undefined);

      const redirected = consumeGoogleRedirect();
      if (redirected && "error" in redirected) {
        setGoogleNotice(redirected.error);
        return;
      }
      const token = redirected && "accessToken" in redirected ? redirected : readStoredToken(sessionStorage);
      const pending = readPickerSession();
      if (token && pending) {
        pollPickerSession(token.accessToken, pending).catch(() => undefined);
      } else if (redirected && "accessToken" in redirected && configured) {
        setGoogleBusy(true);
        beginPicker(redirected.accessToken).catch((error) => {
          setGoogleBusy(false);
          setGoogleNotice(error instanceof Error ? error.message : "Google Photos could not start");
        });
      }
    })().catch(() => undefined);

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "photovault-share") {
        takeShareInboxFiles().then((files) => {
          if (files.length) return addFiles(files);
        }).catch(() => undefined);
      }
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      navigator.serviceWorker?.removeEventListener("message", onMessage);
    };
  }, []);

  const saved = items.filter((item) => item.state === "saved").length;
  const duplicates = items.filter((item) => item.state === "duplicate").length;
  const pending = items.filter((item) => item.state === "waiting" || item.state === "uploading").length;
  const failed = items.filter((item) => item.state === "failed").length;

  return (
    <div className="home-page upload-page">
      <div className="page-header">
        <h1>Upload</h1>
        <button className="icon-btn" type="button" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
          <span className="gear-glyph" aria-hidden="true" />
        </button>
      </div>
      <p className="upload-subtitle">Add photos and videos from this device, including items saved from Google Photos.</p>
      <div className="upload-status-row">
        <div>
          <strong>{items.length ? `${saved} of ${items.length} uploaded` : "Choose photos and videos to add"}</strong>
          <div className="muted">
            {pending ? `${pending} in progress` : duplicates ? `${duplicates} duplicate stored` : failed ? `${failed} failed` : "Ready to upload"}
          </div>
        </div>
      </div>
      <div
        className="drop"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          addFiles(event.dataTransfer.files).catch(() => undefined);
        }}
        onClick={() => inputRef.current?.click()}
      >
        Add photos and videos
        <input
          ref={inputRef}
          type="file"
          accept="image/*,video/*,.heic,.heif"
          multiple
          hidden
          onChange={(event) => event.target.files && addFiles(event.target.files)}
        />
      </div>
      <div className="upload-sources">
        <button className="primary google-photos" type="button" onClick={() => startGooglePhotos().catch(() => undefined)} disabled={googleBusy}>
          {googleBusy ? "Waiting for Google Photos…" : "Google Photos"}
        </button>
        <p className="muted">On Android, you can also share from the Google Photos app to Photo Vault. On iPhone, use this Google Photos button.</p>
      </div>
      {googleNotice && <div className="banner">{googleNotice}</div>}
      {pickerUri && (
        <p>
          <a className="primary picker-link" href={pickerUri} target="_blank" rel="noreferrer">Open Google Photos to choose items</a>
        </p>
      )}
      <div className="queue">
        {items.map((item) => (
          <div className="queue-item" key={item.id}>
            <div className="swatch" />
            <div>
              <strong>{item.name}</strong>
              <div className="muted">
                {formatSize(item.size)}
                {item.state === "waiting" && " · waiting"}
                {item.state === "uploading" && ` · ${item.percent}% uploaded`}
                {item.state === "saved" && " · saved"}
                {item.state === "duplicate" && " · saved as a duplicate copy"}
                {item.state === "failed" && ` · ${item.error ?? "failed"}`}
              </div>
              {item.state === "uploading" && <div className="progress"><span style={{ width: `${item.percent}%` }} /></div>}
            </div>
            {item.state === "failed" && item.size > 0 && (
              <button className="ghost" onClick={() => processQueueItem({ ...item, state: "waiting" }, upsert)}>Retry</button>
            )}
          </div>
        ))}
      </div>
      <p className="muted">Keep the app open while uploading. The queue picks up where it left off next time you open it.</p>
      <button className="upload-cta" type="button" onClick={() => inputRef.current?.click()}>
        <span className="upload-glyph" aria-hidden="true" />
        Add photos and videos
      </button>
      {settingsOpen ? (
        <div className="sheet-scrim" onClick={() => setSettingsOpen(false)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <h2>Settings</h2>
            <p className="muted">Photo Vault keeps originals in your private library. On Android you can share from Google Photos. On iPhone, use the Google Photos button. Cloud-only Google Photos items need to be downloaded or shared first.</p>
            <button className="primary" type="button" onClick={() => setSettingsOpen(false)}>Done</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

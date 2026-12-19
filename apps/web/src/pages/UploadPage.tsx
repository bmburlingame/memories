import { useEffect, useRef, useState } from "react";
import { loadQueue, saveQueueItem, type QueueItem } from "../queue";
import { processQueueItem } from "../upload";

function formatSize(bytes: number) {
  if (bytes > 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function UploadPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<QueueItem[]>([]);
  const running = useRef(false);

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
        if (item.state === "waiting" || item.state === "failed" || item.state === "uploading") {
          await processQueueItem(item, upsert);
        }
      }
    } finally {
      running.current = false;
    }
  }

  useEffect(() => {
    loadQueue().then((stored) => {
      setItems(stored);
      pump(stored).catch(() => undefined);
    });
  }, []);

  async function addFiles(fileList: FileList | File[]) {
    const files = [...fileList];
    const created: QueueItem[] = [];
    for (const file of files) {
      const item: QueueItem = {
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        type: file.type,
        state: "waiting",
        percent: 0,
        completedParts: [],
        blob: file,
      };
      await saveQueueItem(item);
      created.push(item);
    }
    setItems((current) => [...created, ...current]);
    pump(created).catch(() => undefined);
  }

  const saved = items.filter((item) => item.state === "saved").length;
  const duplicates = items.filter((item) => item.state === "duplicate").length;

  return (
    <div>
      <h1>Upload</h1>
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
      <p className="muted">{saved} of {items.length} uploaded {duplicates ? `· ${duplicates} duplicate skipped` : ""}</p>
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
                {item.state === "duplicate" && " · already in your library"}
                {item.state === "failed" && ` · ${item.error ?? "failed"}`}
              </div>
              {item.state === "uploading" && <div className="progress"><span style={{ width: `${item.percent}%` }} /></div>}
            </div>
            {item.state === "failed" && (
              <button className="ghost" onClick={() => processQueueItem({ ...item, state: "waiting" }, upsert)}>Retry</button>
            )}
          </div>
        ))}
      </div>
      <p className="muted">Keep the app open while uploading. The queue picks up where it left off next time you open it.</p>
    </div>
  );
}

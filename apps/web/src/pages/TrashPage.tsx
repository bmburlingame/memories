import { useEffect, useState } from "react";
import type { AssetView } from "@photovault/shared";
import { api } from "../api";

export function TrashPage() {
  const [items, setItems] = useState<AssetView[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  async function load() {
    const page = await api.trash();
    setItems(page.items);
  }

  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function restoreSelected() {
    for (const id of selected) await api.restoreAsset(id);
    setSelected(new Set());
    await load();
  }

  return (
    <div className="home-page">
      <div className="page-header">
        <h1>Trash</h1>
      </div>
      <div className="banner">
        Nothing here is gone for good. Originals stay in storage and in your backup, and you can restore them any time.
      </div>
      <div className="day">
        <strong>{items.length} items in trash</strong>
        <span className="muted">{selected.size} selected</span>
      </div>
      <div className="grid">
        {items.map((item) => (
          <button key={item.id} className="tile" onClick={() => toggle(item.id)}>
            {item.thumbUrl || item.signedThumbUrl || item.posterUrl || item.signedPosterUrl ? (
              <img
                src={item.thumbUrl ?? item.signedThumbUrl ?? item.posterUrl ?? item.signedPosterUrl ?? ""}
                alt=""
                onError={(event) => {
                  const poster = item.posterUrl ?? item.signedPosterUrl;
                  if (poster && event.currentTarget.src !== poster) event.currentTarget.src = poster;
                }}
              />
            ) : null}
            <span className={`select-dot ${selected.has(item.id) ? "on" : ""}`} />
          </button>
        ))}
      </div>
      <div className="trash-actions">
        <button className="ghost" onClick={() => setSelected(new Set(items.map((item) => item.id)))}>Select all</button>
        <button className="primary" disabled={!selected.size} onClick={() => restoreSelected()}>
          Restore {selected.size || ""} {selected.size === 1 ? "item" : "items"}
        </button>
      </div>
    </div>
  );
}

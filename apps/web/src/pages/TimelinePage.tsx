import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { api } from "../api";
import { AccountSheet } from "../components/AccountSheet";
import { ProfileGlyph, SearchGlyph } from "../components/Glyphs";
import { GroupedTimeline, GroupingToggle, useSelection } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { saveAssetToDevice } from "../device-files";
import { errorMessage, plural } from "../format";
import { useVault } from "../vault";

const REFRESH_MS = 8000;

export function TimelinePage() {
  const vault = useVault();
  const openViewer = useOpenViewer();
  const selection = useSelection();
  const [items, setItems] = useState<AssetView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [sort, setSort] = useState<"captured" | "uploaded">("captured");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pages = useRef(1);
  const request = useRef(0);

  // Reloads every page that is already showing, so a refresh never drops items the user loaded.
  async function load() {
    const current = ++request.current;
    const next: AssetView[] = [];
    let nextCursor: string | null = null;
    for (let page = 0; page < pages.current; page += 1) {
      const params = new URLSearchParams({ sort, order });
      if (type) params.set("type", type);
      if (nextCursor) params.set("cursor", nextCursor);
      const result = await api.listAssets(params);
      next.push(...result.items);
      nextCursor = result.cursor;
      if (!nextCursor) break;
    }
    if (current !== request.current) return;
    setItems(next);
    setCursor(nextCursor);
    setLoaded(true);
    setError("");
  }

  const showError = (err: unknown) => setError(errorMessage(err, "Could not load timeline"));

  useEffect(() => {
    pages.current = 1;
  }, [type, sort, order]);

  useEffect(() => {
    load().catch(showError);
    const timer = window.setInterval(() => load().catch(() => undefined), REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      request.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, sort, order, vault.tick]);

  const syncing = items.some((item) => item.status === "processing");
  const visible = useMemo(() => items.filter((item) => item.status !== "processing"), [items]);
  const ids = [...selection.ids];

  async function runOnSelection(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    try {
      await action();
      selection.clear();
    } catch (err) {
      vault.notify(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="home-page">
      <div className="page-header">
        {selection.active ? (
          <>
            <h1>{selection.ids.size} selected</h1>
            <button className="text-btn" type="button" onClick={selection.clear}>Cancel</button>
          </>
        ) : (
          <>
            <h1>Timeline</h1>
            <div className="header-actions">
              <Link className="icon-btn" to="/search" aria-label="Search"><SearchGlyph /></Link>
              <button className="icon-btn profile-btn" type="button" aria-label="Account" onClick={() => setAccountOpen(true)}><ProfileGlyph /></button>
            </div>
          </>
        )}
      </div>
      <div className="segment" role="group" aria-label="Media type">
        {[["", "All"], ["photo", "Photos"], ["video", "Videos"]].map(([value, label]) => (
          <button key={label} className={type === value ? "active" : ""} aria-pressed={type === value} type="button" onClick={() => setType(value)}>{label}</button>
        ))}
      </div>
      <div className="sort-row">
        <select
          className="sort-select"
          aria-label="Sort"
          value={`${sort}:${order}`}
          onChange={(event) => {
            const [nextSort, nextOrder] = event.target.value.split(":") as ["captured" | "uploaded", "asc" | "desc"];
            setSort(nextSort);
            setOrder(nextOrder);
          }}
        >
          <option value="captured:desc">Capture date, newest</option>
          <option value="captured:asc">Capture date, oldest</option>
          <option value="uploaded:desc">Upload date, newest</option>
          <option value="uploaded:asc">Upload date, oldest</option>
        </select>
        <GroupingToggle value={vault.grouping} onChange={vault.setGrouping} />
      </div>
      {error ? <p className="error-copy">{error}</p> : null}
      {syncing ? (
        <div className="sync-notice" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          Syncing images
        </div>
      ) : null}
      <GroupedTimeline
        key={vault.grouping}
        items={visible}
        grouping={vault.grouping}
        stamp={sort === "uploaded" ? "uploadedAt" : "capturedAt"}
        selection={selection}
        onOpen={(id) => openViewer(id, visible)}
      />
      {cursor ? (
        <button
          className="secondary load-more"
          type="button"
          onClick={() => {
            pages.current += 1;
            load().catch(showError);
          }}
        >
          Load more
        </button>
      ) : null}
      {loaded && !visible.length && !syncing && !error ? <p className="muted empty-copy">No photos or videos yet. Upload from the mobile app and they will appear here.</p> : null}
      {selection.active ? (
        <div className="action-bar" role="toolbar" aria-label="Selected items">
          <button type="button" disabled={busy || !ids.length} onClick={() => vault.addToAlbum(ids, selection.clear)}>Add to album</button>
          <button
            type="button"
            disabled={busy || !ids.length}
            onClick={() => runOnSelection(async () => {
              for (const id of ids) await saveAssetToDevice(id);
              vault.notify(ids.length === 1 ? "Saved to this device" : `${plural(ids.length, "item")} saved to this device`);
            }, "Could not save")}
          >
            Save to device
          </button>
          <button
            type="button"
            disabled={busy || !ids.length}
            onClick={() => runOnSelection(async () => {
              for (const id of ids) await api.setFavorite(id, true);
              vault.changed();
            }, "Could not update favorites")}
          >
            Favorite
          </button>
          <button type="button" className="danger" disabled={busy || !ids.length} onClick={() => runOnSelection(() => vault.moveToTrash(ids), "Could not delete")}>Delete</button>
        </div>
      ) : null}
      {accountOpen ? (
        <AccountSheet
          items={items}
          onClose={() => setAccountOpen(false)}
          onSelect={() => {
            setAccountOpen(false);
            selection.start();
          }}
        />
      ) : null}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { api } from "../api";

function dayLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function durationLabel(seconds: number | null) {
  if (!seconds) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export function TimelinePage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<AssetView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [sort, setSort] = useState<"captured" | "uploaded">("captured");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [error, setError] = useState("");

  async function load(reset: boolean) {
    const params = new URLSearchParams({ sort, order });
    if (type) params.set("type", type);
    if (!reset && cursor) params.set("cursor", cursor);
    const page = await api.listAssets(params);
    setItems((current) => (reset ? page.items : [...current, ...page.items]));
    setCursor(page.cursor);
  }

  useEffect(() => {
    load(true).catch((err) => setError(err instanceof Error ? err.message : "Could not load timeline"));
    const timer = window.setInterval(() => {
      load(true).catch(() => undefined);
    }, 8000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, sort, order]);

  const syncing = items.some((item) => item.status === "processing");
  const visibleItems = useMemo(
    () => items.filter((item) => item.status !== "processing"),
    [items],
  );

  const groups = useMemo(() => {
    const map = new Map<string, AssetView[]>();
    for (const item of visibleItems) {
      const key = (sort === "uploaded" ? item.uploadedAt : item.capturedAt).slice(0, 10);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.entries()];
  }, [visibleItems, sort]);

  return (
    <div>
      <div className="topbar">
        <h1>Timeline</h1>
        <Link className="muted" to="/trash">Trash</Link>
      </div>
      <div className="chips">
        {["", "photo", "video"].map((value) => (
          <button key={value || "all"} className={`chip ${type === value ? "active" : ""}`} onClick={() => setType(value)}>
            {value === "" ? "All" : value === "photo" ? "Photos" : "Videos"}
          </button>
        ))}
        <select className="chip" value={`${sort}:${order}`} onChange={(e) => {
          const [nextSort, nextOrder] = e.target.value.split(":") as ["captured" | "uploaded", "asc" | "desc"];
          setSort(nextSort);
          setOrder(nextOrder);
        }}>
          <option value="captured:desc">Capture date, newest</option>
          <option value="captured:asc">Capture date, oldest</option>
          <option value="uploaded:desc">Upload date, newest</option>
          <option value="uploaded:asc">Upload date, oldest</option>
        </select>
      </div>
      {syncing && (
        <div className="sync-notice" role="status" aria-live="polite">
          <span className="sync-spinner" aria-hidden="true" />
          Syncing images
        </div>
      )}
      {error && <p style={{ color: "var(--danger)" }}>{error}</p>}
      {groups.map(([day, group]) => (
        <section key={day}>
          <div className="day">
            <h2>{dayLabel(group[0][sort === "uploaded" ? "uploadedAt" : "capturedAt"])}</h2>
            <span className="muted">{group.length} items</span>
          </div>
          <div className="grid">
            {group.map((item) => (
              <button key={item.id} className="tile" onClick={() => navigate(`/viewer/${item.id}`)}>
                {item.thumbUrl ? <img src={item.thumbUrl} alt="" /> : null}
                {item.status === "needs_attention" && <span className="needs">Needs attention</span>}
                {item.type === "video" && durationLabel(item.durationSec) && <span className="badge">{durationLabel(item.durationSec)}</span>}
              </button>
            ))}
          </div>
        </section>
      ))}
      {cursor && <button className="ghost" onClick={() => load(false)}>Load more</button>}
      {!visibleItems.length && !syncing && !error && <p className="muted">No photos or videos yet. Upload something to start the timeline.</p>}
    </div>
  );
}

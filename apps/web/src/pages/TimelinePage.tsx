import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { api } from "../api";
import { signOut } from "../auth";

function dayLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function durationLabel(seconds: number | null) {
  if (!seconds) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function countLabel(items: AssetView[], filter: string) {
  const count = items.length;
  const photosOnly = filter === "photo" || items.every((item) => item.type === "photo");
  const videosOnly = filter === "video" || items.every((item) => item.type === "video");
  if (photosOnly) return `${count} photo${count === 1 ? "" : "s"}`;
  if (videosOnly) return `${count} video${count === 1 ? "" : "s"}`;
  return `${count} item${count === 1 ? "" : "s"}`;
}

function matchesQuery(item: AssetView, query: string, sort: "captured" | "uploaded") {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const stamp = sort === "uploaded" ? item.uploadedAt : item.capturedAt;
  const scanBits = [
    item.searchText,
    ...(item.scan?.labels.map((label) => label.name) ?? []),
    ...(item.scan?.objects.map((label) => label.name) ?? []),
    ...(item.scan?.text.map((line) => line.text) ?? []),
  ].join(" ").toLowerCase();
  return item.fileName.toLowerCase().includes(needle)
    || dayLabel(stamp).toLowerCase().includes(needle)
    || stamp.toLowerCase().includes(needle)
    || scanBits.includes(needle);
}

function tileStillUrl(item: AssetView) {
  return item.thumbUrl ?? item.signedThumbUrl ?? (item.type === "video" ? item.posterUrl ?? item.signedPosterUrl ?? null : null);
}

function TimelineTile({
  item,
  className,
  overflow = 0,
  onOpen,
}: {
  item: AssetView;
  className?: string;
  overflow?: number;
  onOpen: () => void;
}) {
  const still = tileStillUrl(item);
  const poster = item.type === "video" ? item.posterUrl ?? item.signedPosterUrl ?? null : null;
  return (
    <button className={`tile ${className ?? ""}`} onClick={onOpen} aria-label={item.fileName}>
      {still ? (
        <img
          src={still}
          alt=""
          onError={(event) => {
            if (poster && event.currentTarget.src !== poster) event.currentTarget.src = poster;
          }}
        />
      ) : null}
      {item.status === "needs_attention" && <span className="needs">Needs attention</span>}
      {overflow > 0 ? <span className="overflow-badge">+{overflow}</span> : item.type === "video" && durationLabel(item.durationSec) ? <span className="badge">{durationLabel(item.durationSec)}</span> : null}
    </button>
  );
}

function DayMosaic({
  items,
  expanded,
  onOpen,
  onExpand,
}: {
  items: AssetView[];
  expanded: boolean;
  onOpen: (id: string) => void;
  onExpand: () => void;
}) {
  const collapsed = !expanded && items.length > 3;
  const visible = collapsed ? items.slice(0, 3) : items;
  const overflow = collapsed ? items.length - 3 : 0;
  const rest = collapsed ? [] : visible.slice(3);

  if (visible.length === 1) {
    return (
      <div className="mosaic mosaic-one">
        <TimelineTile item={visible[0]} className="featured wide" onOpen={() => onOpen(visible[0].id)} />
      </div>
    );
  }

  if (visible.length === 2) {
    return (
      <div className="mosaic mosaic-two">
        {visible.map((item) => (
          <TimelineTile key={item.id} item={item} onOpen={() => onOpen(item.id)} />
        ))}
      </div>
    );
  }

  return (
    <div className="mosaic-block">
      <div className="mosaic mosaic-feature">
        <TimelineTile item={visible[0]} className="featured" onOpen={() => onOpen(visible[0].id)} />
        <TimelineTile item={visible[1]} onOpen={() => onOpen(visible[1].id)} />
        <TimelineTile
          item={visible[2]}
          overflow={overflow}
          onOpen={() => (overflow ? onExpand() : onOpen(visible[2].id))}
        />
      </div>
      {rest.length ? (
        <div className="grid mosaic-rest">
          {rest.map((item) => (
            <TimelineTile key={item.id} item={item} onOpen={() => onOpen(item.id)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function TimelinePage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<AssetView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [sort, setSort] = useState<"captured" | "uploaded">("captured");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());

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
    () => items.filter((item) => item.status !== "processing" && matchesQuery(item, query, sort)),
    [items, query, sort],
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
    <div className="home-page">
      <div className="page-header">
        <h1>Timeline</h1>
        <div className="header-actions">
          <button
            className="icon-btn"
            type="button"
            aria-label="Search"
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((open) => !open)}
          >
            <span className="search-glyph" aria-hidden="true" />
          </button>
          <button
            className="icon-btn profile-btn"
            type="button"
            aria-label="Account"
            onClick={() => setAccountOpen(true)}
          >
            <span className="profile-glyph" aria-hidden="true" />
          </button>
        </div>
      </div>
      {searchOpen ? (
        <input
          className="search-field"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by filename, date, or label"
          autoFocus
        />
      ) : null}
      <div className="segment" role="tablist" aria-label="Media type">
        {["", "photo", "video"].map((value) => (
          <button
            key={value || "all"}
            className={type === value ? "active" : ""}
            type="button"
            onClick={() => setType(value)}
          >
            {value === "" ? "All" : value === "photo" ? "Photos" : "Videos"}
          </button>
        ))}
      </div>
      <div className="sort-row">
        <select className="sort-select" value={`${sort}:${order}`} onChange={(e) => {
          const [nextSort, nextOrder] = e.target.value.split(":") as ["captured" | "uploaded", "asc" | "desc"];
          setSort(nextSort);
          setOrder(nextOrder);
        }}>
          <option value="captured:desc">Capture date, newest</option>
          <option value="captured:asc">Capture date, oldest</option>
          <option value="uploaded:desc">Upload date, newest</option>
          <option value="uploaded:asc">Upload date, oldest</option>
        </select>
        <Link className="muted trash-link" to="/trash">Trash</Link>
      </div>
      {syncing && (
        <div className="sync-notice" role="status" aria-live="polite">
          <span className="sync-spinner" aria-hidden="true" />
          Syncing images
        </div>
      )}
      {error && <p className="error-copy">{error}</p>}
      {groups.map(([day, group]) => (
        <section key={day} className="day-block">
          <div className="day">
            <h2>{dayLabel(group[0][sort === "uploaded" ? "uploadedAt" : "capturedAt"])}</h2>
            <span className="muted">{countLabel(group, type)}</span>
          </div>
          <DayMosaic
            items={group}
            expanded={expandedDays.has(day)}
            onOpen={(id) => navigate(`/viewer/${id}`)}
            onExpand={() => setExpandedDays((current) => new Set(current).add(day))}
          />
        </section>
      ))}
      {cursor && <button className="ghost load-more" onClick={() => load(false)}>Load more</button>}
      {!visibleItems.length && !syncing && !error && (
        <p className="muted empty-copy">
          {query.trim() ? "No matching photos or videos." : "No photos or videos yet. Upload something to start the timeline."}
        </p>
      )}
      {accountOpen ? (
        <div className="sheet-scrim" onClick={() => setAccountOpen(false)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <h2>Account</h2>
            <Link className="sheet-row" to="/trash" onClick={() => setAccountOpen(false)}>Trash</Link>
            <button
              className="primary"
              type="button"
              onClick={() => {
                signOut();
                navigate("/signin", { replace: true });
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import type { AssetView } from "@photovault/shared";
import { countLabel, durationLabel, groupAssets, groupTitle, placeholderLabel, tileSources, type TimelineGrouping, type TimelineStamp } from "../format";

export interface Selection {
  active: boolean;
  ids: Set<string>;
  /** Turns select mode on, optionally starting with one item. */
  start: (id?: string) => void;
  toggle: (id: string) => void;
  set: (ids: string[]) => void;
  clear: () => void;
}

export function useSelection(): Selection {
  const [active, setActive] = useState(false);
  const [ids, setIds] = useState<Set<string>>(new Set());
  return {
    active,
    ids,
    start: (id) => {
      setActive(true);
      setIds(new Set(id ? [id] : []));
    },
    toggle: (id) => setIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    }),
    set: (next) => setIds(new Set(next)),
    clear: () => {
      setActive(false);
      setIds(new Set());
    },
  };
}

/** Shows the best available still, falling back through the other sources and then to a label. */
export function AssetImage({ item, label = true }: { item: AssetView; label?: boolean }) {
  const sources = tileSources(item);
  const [failed, setFailed] = useState<string[]>([]);
  const source = sources.find((url) => !failed.includes(url));
  if (source) return <img src={source} alt="" loading="lazy" draggable={false} onError={() => setFailed((current) => [...current, source])} />;
  return label ? <span className="tile-note">{placeholderLabel(item)}</span> : null;
}

const LONG_PRESS_MS = 280;

export function Tile({
  item,
  className = "",
  overflow = 0,
  selection,
  onOpen,
}: {
  item: AssetView;
  className?: string;
  overflow?: number;
  selection?: Selection;
  onOpen: () => void;
}) {
  const timer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const selecting = Boolean(selection?.active);
  const selected = Boolean(selection?.ids.has(item.id));
  const duration = item.type === "video" ? durationLabel(item.durationSec) : null;

  const cancelPress = () => window.clearTimeout(timer.current);
  useEffect(() => cancelPress, []);

  return (
    <div className={`tile ${className} ${selected ? "selected" : ""}`}>
      <button
        type="button"
        className="tile-open"
        aria-label={overflow ? `Show ${overflow} more` : item.fileName}
        aria-pressed={selecting ? selected : undefined}
        onPointerDown={() => {
          longPressed.current = false;
          if (!selection || selecting) return;
          timer.current = window.setTimeout(() => {
            longPressed.current = true;
            selection.start(item.id);
          }, LONG_PRESS_MS);
        }}
        onPointerUp={cancelPress}
        onPointerLeave={cancelPress}
        onPointerCancel={cancelPress}
        onContextMenu={(event) => {
          if (longPressed.current) event.preventDefault();
        }}
        onClick={() => {
          // The click that ends a long press already selected this item.
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          if (selecting) selection?.toggle(item.id);
          else onOpen();
        }}
      >
        <AssetImage key={item.status} item={item} />
      </button>
      {selecting ? (
        <span className={`check-mark ${selected ? "on" : ""}`} aria-hidden="true">{selected ? "✓" : ""}</span>
      ) : (
        <>
          {selection ? (
            <button type="button" className="check-mark hover-check" aria-label={`Select ${item.fileName}`} onClick={() => selection.start(item.id)} />
          ) : null}
          {item.favorite ? <span className="favorite-badge" aria-label="Favorite">♥</span> : null}
        </>
      )}
      {overflow > 0 ? <span className="badge">+{overflow}</span> : duration ? <span className="badge">{duration}</span> : null}
    </div>
  );
}

export function TileGrid({ items, selection, onOpen }: { items: AssetView[]; selection?: Selection; onOpen: (id: string) => void }) {
  return (
    <div className="grid">
      {items.map((item) => <Tile key={item.id} item={item} selection={selection} onOpen={() => onOpen(item.id)} />)}
    </div>
  );
}

function Mosaic({
  items,
  expanded,
  selection,
  onOpen,
  onExpand,
}: {
  items: AssetView[];
  expanded: boolean;
  selection?: Selection;
  onOpen: (id: string) => void;
  onExpand: () => void;
}) {
  if (items.length <= 3) {
    return (
      <div className={`mosaic mosaic-${items.length}`}>
        {items.map((item) => <Tile key={item.id} item={item} selection={selection} onOpen={() => onOpen(item.id)} />)}
      </div>
    );
  }
  const overflow = expanded ? 0 : items.length - 3;
  const rest = expanded ? items.slice(3) : [];
  return (
    <>
      <div className="mosaic mosaic-feature">
        {items.slice(0, 3).map((item, index) => {
          const last = index === 2 && overflow > 0;
          return (
            <Tile key={item.id} item={item} overflow={last ? overflow : 0} selection={selection} onOpen={() => (last ? onExpand() : onOpen(item.id))} />
          );
        })}
      </div>
      {rest.length ? <TileGrid items={rest} selection={selection} onOpen={onOpen} /> : null}
    </>
  );
}

export function GroupedTimeline({
  items,
  grouping,
  stamp,
  selection,
  onOpen,
}: {
  items: AssetView[];
  grouping: TimelineGrouping;
  stamp?: TimelineStamp;
  selection?: Selection;
  onOpen: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  return (
    <div className="day-list">
      {groupAssets(items, grouping, stamp).map(([key, group]) => {
        // Selecting shows every item so nothing hidden behind "+N" is missed.
        const open = group.length > 3 && (expanded.has(key) || Boolean(selection?.active));
        return (
          <section key={key} className={`day-block ${open ? "open" : ""}`}>
            <div className="day">
              <h2>{groupTitle(group[0][stamp ?? "capturedAt"], grouping, key)}</h2>
              <span className="muted">{countLabel(group)}</span>
            </div>
            <Mosaic
              items={group}
              expanded={open}
              selection={selection}
              onOpen={onOpen}
              onExpand={() => setExpanded((current) => new Set(current).add(key))}
            />
          </section>
        );
      })}
    </div>
  );
}

export function GroupingToggle({ value, onChange }: { value: TimelineGrouping; onChange: (value: TimelineGrouping) => void }) {
  return (
    <div className="grouping" role="group" aria-label="Group by">
      {(["day", "month"] as const).map((option) => (
        <button key={option} type="button" className={value === option ? "active" : ""} aria-pressed={value === option} onClick={() => onChange(option)}>
          {option === "day" ? "Daily" : "Monthly"}
        </button>
      ))}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import type { AssetFace, AssetView, Person, ScanLabel } from "@photovault/shared";
import { api } from "../api";
import { AlbumsGlyph, BackGlyph, CloseGlyph, ForwardGlyph, HeartGlyph, InfoGlyph, MoreGlyph, RestoreGlyph, ShareGlyph, TrashGlyph } from "../components/Glyphs";
import { FaceCrop } from "../components/FaceCrop";
import { DeleteForeverSheet } from "../components/DeleteForeverSheet";
import { NameSheet } from "../components/NameSheet";
import { Sheet } from "../components/Sheet";
import { AssetImage } from "../components/Tiles";
import { saveAssetToDevice, shareAsset } from "../device-files";
import { dayLabel, errorMessage, formatBytes, mediaUrl, placeholderLabel } from "../format";
import { loadAllAssets, loadAllTrash } from "../library";
import { useVault } from "../vault";

const SCAN_POLL_MS = 2500;

function backupLabel(status: AssetView["backupStatus"]) {
  if (status === "replicated") return "Replicated to Deep Archive";
  if (status === "unavailable") return "Unavailable";
  return "Pending";
}

function takenLabel(asset: AssetView) {
  const taken = new Date(asset.capturedAt).toLocaleString();
  if (asset.capturedAtSource === "upload" || (!asset.capturedAtSource && asset.capturedAt === asset.uploadedAt)) {
    return `${taken} (from upload time; no capture date found)`;
  }
  return taken;
}

function scanStatusLabel(asset: AssetView) {
  const status = asset.scan?.status ?? asset.enrichStatus;
  if (status === "ready") return asset.scan?.source === "local-dev" ? "Local development scan complete" : "Scan complete";
  if (status === "failed") return `Scan failed${asset.scan?.error ? ` · ${asset.scan.error}` : ""}`;
  if (status === "skipped" || status === "disabled") return "Not scanned yet";
  return "Scan pending";
}

const withConfidence = (name: string, confidence: number) => `${name} (${Math.round(confidence)}%)`;
const labelList = (labels: ScanLabel[]) => labels.map((item) => withConfidence(item.name, item.confidence)).join(", ") || "None";

function InfoSheet({ asset, onClose, onNameFace }: { asset: AssetView; onClose: () => void; onNameFace: (face: AssetFace) => void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const faces = asset.faces ?? [];
  const hasFaces = faces.length > 0;
  useEffect(() => {
    if (hasFaces) api.listPeople().then((result) => setPeople(result.people)).catch(() => undefined);
  }, [hasFaces]);

  const rows: [string, ReactNode][] = [
    ["Date taken", takenLabel(asset)],
    ["Uploaded", new Date(asset.uploadedAt).toLocaleString()],
    ["File", asset.fileName],
    ["File size", formatBytes(asset.byteSize)],
    ["Dimensions", asset.width && asset.height ? `${asset.width} × ${asset.height}` : "Unknown"],
  ];
  if (asset.gps) rows.push(["Location", `${asset.gps.lat.toFixed(5)}, ${asset.gps.lon.toFixed(5)}`]);
  rows.push(["Backup", backupLabel(asset.backupStatus)], ["AI scan", scanStatusLabel(asset)]);
  if (asset.scan?.status === "ready") {
    rows.push(
      ["Labels", labelList(asset.scan.labels)],
      ["Objects", labelList(asset.scan.objects)],
      ["Text", asset.scan.text.map((item) => withConfidence(item.text, item.confidence)).join(", ") || "None"],
    );
  }
  if (asset.hasDuplicates) rows.push(["Duplicates", `${asset.duplicateCount} extra ${asset.duplicateCount === 1 ? "copy" : "copies"} stored`]);
  return (
    <Sheet title="Info" onClose={onClose}>
      {hasFaces ? (
        <div className="face-row" role="group" aria-label="People in this photo">
          {faces.map((face) => {
            const name = people.find((person) => person.id === face.personId)?.name;
            return (
              <button key={face.id} type="button" onClick={() => onNameFace(face)}>
                <FaceCrop asset={asset} face={face} size={64} />
                <span>{name || "Add name"}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <dl className="info-list">
        {rows.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
      </dl>
      {asset.scan?.note ? <p className="muted">{asset.scan.note}</p> : null}
      <button className="primary" type="button" onClick={onClose}>Close</button>
    </Sheet>
  );
}

/** True when a click landed on the empty area around a photo that is fitted inside its element. */
function isOutsidePhoto(image: HTMLImageElement, x: number, y: number) {
  if (!image.naturalWidth || !image.naturalHeight) return false;
  const box = image.getBoundingClientRect();
  const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
  return Math.abs(x - (box.left + box.width / 2)) > (image.naturalWidth * scale) / 2
    || Math.abs(y - (box.top + box.height / 2)) > (image.naturalHeight * scale) / 2;
}

function Tool({ label, danger, disabled, onClick, children }: { label: string; danger?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`viewer-tool ${danger ? "danger-tool" : ""}`} disabled={disabled} onClick={onClick}>
      {children}
      {label}
    </button>
  );
}

export function ViewerPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const vault = useVault();
  const [asset, setAsset] = useState<AssetView | null>(null);
  const [neighbors, setNeighbors] = useState<AssetView[]>(vault.viewerItems);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState<"info" | "more" | null>(null);
  const [namingFace, setNamingFace] = useState<AssetFace | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [purging, setPurging] = useState(false);
  const touchX = useRef<number | null>(null);
  const activeThumb = useRef<HTMLButtonElement>(null);
  const closeSheet = useCallback(() => setSheet(null), []);

  useEffect(() => {
    let cancelled = false;
    setZoomed(false);
    setError("");
    api.getAsset(id)
      .then((detail) => {
        if (!cancelled) setAsset(detail.asset);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, "Could not open this item"));
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Opened directly by URL: there is no originating list, so load the matching one.
  const inTrash = Boolean(asset?.deletedAt);
  const needsNeighbors = Boolean(asset) && !neighbors.length;
  useEffect(() => {
    if (!needsNeighbors) return;
    (inTrash ? loadAllTrash() : loadAllAssets()).then(setNeighbors).catch(() => undefined);
  }, [needsNeighbors, inTrash]);

  const scanStatus = asset?.scan?.status ?? asset?.enrichStatus;
  const waiting = asset?.id === id && (asset.status === "processing" || scanStatus === "pending");
  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      api.getAsset(id).then((detail) => {
        if (!cancelled) setAsset(detail.asset);
      }).catch(() => undefined);
    }, SCAN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [waiting, id]);

  const index = neighbors.findIndex((item) => item.id === id);
  const previous = index > 0 ? neighbors[index - 1] : undefined;
  const next = index >= 0 ? neighbors[index + 1] : undefined;
  // Replacing keeps Back pointing at the page the viewer was opened from.
  const show = (item?: AssetView) => item && navigate(`/viewer/${item.id}`, { replace: true });

  useEffect(() => {
    activeThumb.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [index, neighbors.length]);

  function close() {
    if ((window.history.state as { idx?: number } | null)?.idx) navigate(-1);
    else navigate(inTrash ? "/trash" : "/", { replace: true });
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector(".sheet")) return;
      if (event.key === "Escape") close();
      if (event.target instanceof HTMLVideoElement) return;
      if (event.key === "ArrowLeft") show(previous);
      if (event.key === "ArrowRight") show(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      vault.notify(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (!asset || asset.id !== id) {
    return (
      <div className="viewer">
        <header>
          <button className="viewer-circle" type="button" aria-label="Back" onClick={close}><BackGlyph /></button>
          <button className="viewer-circle" type="button" aria-label="Close" title="Close (Esc)" onClick={close}><CloseGlyph /></button>
        </header>
        <div className="stage">{error ? <p>{error}</p> : <span className="spinner" role="status" aria-label="Loading" />}</div>
      </div>
    );
  }

  const still = mediaUrl(asset, "preview") ?? mediaUrl(asset, "poster");
  const proxy = mediaUrl(asset, "proxy");

  const toggleFavorite = () => run(async () => {
    const result = await api.setFavorite(asset.id, !asset.favorite);
    setAsset({ ...asset, favorite: result.asset.favorite });
    vault.changed();
  }, "Could not update favorite");

  return (
    <div className="viewer">
      <header>
        <button className="viewer-circle" type="button" aria-label="Back" onClick={close}><BackGlyph /></button>
        <div className="viewer-heading">
          <strong>{dayLabel(asset.capturedAt)}</strong>
          <span>{new Date(asset.capturedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}{inTrash ? " · In Trash" : ""}</span>
        </div>
        <div className="viewer-actions">
          <button className="viewer-circle" type="button" aria-label="More" onClick={() => setSheet("more")}><MoreGlyph /></button>
          <button className="viewer-circle" type="button" aria-label="Close" title="Close (Esc)" onClick={close}><CloseGlyph /></button>
        </div>
      </header>
      <div
        className={`stage ${zoomed ? "zoomed" : ""}`}
        onClick={(event) => {
          const { target } = event;
          const onEmptyArea = target === event.currentTarget
            || (target instanceof HTMLImageElement && isOutsidePhoto(target, event.clientX, event.clientY));
          if (onEmptyArea && !zoomed) close();
        }}
        onTouchStart={(event) => {
          touchX.current = event.touches.length === 1 && !zoomed ? event.touches[0].clientX : null;
        }}
        onTouchEnd={(event) => {
          // Ignore swipes while the page is pinch-zoomed; those are pans.
          if (touchX.current == null || (window.visualViewport?.scale ?? 1) > 1.01) return;
          const dx = event.changedTouches[0].clientX - touchX.current;
          touchX.current = null;
          if (dx > 40) show(previous);
          if (dx < -40) show(next);
        }}
      >
        {asset.type === "video" && proxy ? (
          <video key={asset.id} src={proxy} poster={mediaUrl(asset, "poster") ?? undefined} controls playsInline />
        ) : still ? (
          <img key={asset.id} src={still} alt={asset.fileName} onDoubleClick={() => setZoomed((value) => !value)} />
        ) : (
          <p className="stage-note">{placeholderLabel(asset)}</p>
        )}
        {previous ? <button className="viewer-circle stage-arrow left" type="button" aria-label="Previous" onClick={() => show(previous)}><BackGlyph /></button> : null}
        {next ? <button className="viewer-circle stage-arrow right" type="button" aria-label="Next" onClick={() => show(next)}><ForwardGlyph /></button> : null}
      </div>
      <div className="viewer-strip-wrap">
        <div className="viewer-strip">
          {neighbors.map((item) => (
            <button
              key={item.id}
              ref={item.id === id ? activeThumb : undefined}
              type="button"
              className={item.id === id ? "active" : ""}
              aria-label={item.fileName}
              aria-current={item.id === id}
              onClick={() => show(item)}
            >
              <AssetImage item={item} label={false} />
            </button>
          ))}
        </div>
        <p className="viewer-hint touch-hint">Swipe for next, pinch to zoom</p>
        <p className="viewer-hint pointer-hint">Arrow keys for next, double-click to zoom, Esc to close</p>
      </div>
      <div className="viewer-toolbar" role="toolbar" aria-label="Photo actions">
        {inTrash ? (
          <Tool
            label="Restore"
            disabled={busy}
            onClick={() => run(async () => {
              await api.restoreAsset(asset.id);
              vault.notify("Restored");
              vault.changed();
              close();
            }, "Could not restore")}
          >
            <RestoreGlyph />
          </Tool>
        ) : (
          <>
            <Tool label={asset.favorite ? "Favorited" : "Favorite"} disabled={busy} onClick={toggleFavorite}><HeartGlyph filled={asset.favorite} /></Tool>
            <Tool label="Album" onClick={() => vault.addToAlbum([asset.id])}><AlbumsGlyph /></Tool>
          </>
        )}
        <Tool
          label="Share"
          disabled={busy}
          onClick={() => run(async () => {
            const message = await shareAsset(asset);
            if (message) vault.notify(message);
          }, "Could not share")}
        >
          <ShareGlyph />
        </Tool>
        <Tool label="Info" onClick={() => setSheet("info")}><InfoGlyph /></Tool>
        {inTrash ? (
          <Tool label="Delete forever" danger disabled={busy} onClick={() => setPurging(true)}><TrashGlyph /></Tool>
        ) : (
          <Tool
            label="Delete"
            danger
            disabled={busy}
            onClick={() => run(async () => {
              await vault.moveToTrash([asset.id]);
              close();
            }, "Could not delete")}
          >
            <TrashGlyph />
          </Tool>
        )}
      </div>
      {purging ? <DeleteForeverSheet ids={[asset.id]} onClose={() => setPurging(false)} onDeleted={close} /> : null}
      {sheet === "info" ? (
        <InfoSheet
          asset={asset}
          onClose={closeSheet}
          onNameFace={(face) => {
            setSheet(null);
            setNamingFace(face);
          }}
        />
      ) : null}
      {namingFace ? (
        <NameSheet
          asset={asset}
          face={namingFace}
          allowCorrection
          onClose={() => {
            setNamingFace(null);
            setSheet("info");
          }}
          onSaved={() => {
            setNamingFace(null);
            setSheet("info");
            api.getAsset(asset.id).then((detail) => setAsset((current) => (current?.id === asset.id ? detail.asset : current))).catch(() => undefined);
          }}
        />
      ) : null}
      {sheet === "more" ? (
        <Sheet title={asset.type === "video" ? "Video" : "Photo"} onClose={closeSheet}>
          <button
            className="sheet-row"
            type="button"
            onClick={() => {
              setSheet(null);
              run(() => saveAssetToDevice(asset.id), "Could not save");
            }}
          >
            Save to this device
          </button>
          <button className="sheet-row" type="button" onClick={() => setSheet("info")}>Info</button>
          <button className="primary" type="button" onClick={closeSheet}>Close</button>
        </Sheet>
      ) : null}
    </div>
  );
}

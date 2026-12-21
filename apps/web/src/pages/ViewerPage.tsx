import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import type { AssetView, ScanResult } from "@photovault/shared";
import { api } from "../api";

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
  if (status === "failed") return "Scan failed";
  if (status === "skipped" || status === "disabled") return "Not scanned yet";
  return "Scan pending";
}

function ScanInfo({ scan }: { scan: ScanResult | null | undefined }) {
  if (!scan || scan.status === "pending" || scan.status === "disabled" || scan.status === "skipped") {
    return <p className="muted">{scanStatusLabel({ scan, enrichStatus: scan?.status ?? "pending" } as AssetView)}</p>;
  }
  if (scan.status === "failed") {
    return <p className="error-copy">Scan failed{scan.error ? ` · ${scan.error}` : ""}</p>;
  }
  return (
    <div className="scan-block">
      {scan.note ? <p className="muted">{scan.note}</p> : null}
      <p><strong>Labels</strong> {scan.labels.length ? scan.labels.map((item) => `${item.name} (${Math.round(item.confidence)}%)`).join(", ") : "None"}</p>
      <p><strong>Objects</strong> {scan.objects.length ? scan.objects.map((item) => `${item.name} (${Math.round(item.confidence)}%)`).join(", ") : "None"}</p>
      <p><strong>Text</strong> {scan.text.length ? scan.text.map((item) => `${item.text} (${Math.round(item.confidence)}%)`).join(", ") : "None"}</p>
    </div>
  );
}

export function ViewerPage({ onMovedToTrash }: { onMovedToTrash: (id: string) => void }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [asset, setAsset] = useState<AssetView | null>(null);
  const [neighbors, setNeighbors] = useState<AssetView[]>([]);
  const [touchX, setTouchX] = useState<number | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);

  async function load(assetId: string) {
    const detail = await api.getAsset(assetId);
    setAsset(detail.asset);
    const page = await api.listAssets(new URLSearchParams({ sort: "captured", order: "desc" }));
    setNeighbors(page.items);
  }

  useEffect(() => {
    if (id) load(id).catch(() => undefined);
  }, [id]);

  useEffect(() => {
    if (!asset || asset.enrichStatus === "ready" || asset.enrichStatus === "failed" || asset.scan?.status === "ready") return;
    const timer = window.setInterval(() => {
      if (id) load(id).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [asset, id]);

  const index = neighbors.findIndex((item) => item.id === asset?.id);
  function go(delta: number) {
    const next = neighbors[index + delta];
    if (next) navigate(`/viewer/${next.id}`);
  }

  async function onDelete() {
    if (!asset) return;
    await api.deleteAsset(asset.id);
    onMovedToTrash(asset.id);
    navigate("/");
  }

  if (!asset) return <div className="viewer"><p style={{ padding: 24 }}>Loading…</p></div>;

  const preview = asset.previewUrl ?? asset.signedPreviewUrl;
  const proxy = asset.proxyUrl ?? asset.signedProxyUrl;
  const poster = asset.posterUrl ?? asset.signedPosterUrl;

  return (
    <div
      className="viewer"
      onTouchStart={(event) => setTouchX(event.changedTouches[0].clientX)}
      onTouchEnd={(event) => {
        if (touchX == null) return;
        const dx = event.changedTouches[0].clientX - touchX;
        if (dx > 40) go(-1);
        if (dx < -40) go(1);
      }}
    >
      <header>
        <button className="ghost" onClick={() => navigate(-1)}>Back</button>
        <div>
          <div>Taken {new Date(asset.capturedAt).toLocaleString()}</div>
        </div>
        <button className="ghost" onClick={() => setInfoOpen((open) => !open)} aria-pressed={infoOpen}>Info</button>
      </header>
      <div className="stage">
        {asset.type === "video" && proxy ? (
          <video src={proxy} poster={poster ?? undefined} controls playsInline />
        ) : preview ? (
          <img src={preview} alt={asset.fileName} />
        ) : (
          <div className="tile" style={{ width: 280 }} />
        )}
      </div>
      {infoOpen ? (
        <div className="info">
          <h2>Info</h2>
          <dl>
            <dt>Taken</dt><dd>{takenLabel(asset)}</dd>
            <dt>Uploaded</dt><dd>{new Date(asset.uploadedAt).toLocaleString()}</dd>
            <dt>Folder</dt><dd>Unfiled</dd>
            <dt>File</dt><dd>{asset.fileName} · {asset.byteSize >= 1024 * 1024 ? `${(asset.byteSize / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(asset.byteSize / 1024))} KB`}</dd>
            <dt>Backup</dt><dd>{backupLabel(asset.backupStatus)}. Deep Archive copies are not instantly viewable.</dd>
            <dt>AI scan</dt><dd>{scanStatusLabel(asset)}</dd>
            {asset.hasDuplicates ? <><dt>Duplicates</dt><dd>{asset.duplicateCount} extra {asset.duplicateCount === 1 ? "copy" : "copies"} stored</dd></> : null}
          </dl>
          <ScanInfo scan={asset.scan} />
          <div className="chips">
            <button className="ghost" onClick={() => go(-1)}>Previous</button>
            <button className="ghost" onClick={() => go(1)}>Next</button>
            {asset.originalUrl && <a className="primary" href={asset.originalUrl}>Download original</a>}
            <button className="danger" onClick={() => onDelete()}>Delete</button>
          </div>
        </div>
      ) : (
        <div className="info">
          <div className="chips">
            <button className="ghost" onClick={() => go(-1)}>Previous</button>
            <button className="ghost" onClick={() => go(1)}>Next</button>
            <button className="ghost" onClick={() => setInfoOpen(true)}>Info</button>
            {asset.originalUrl && <a className="primary" href={asset.originalUrl}>Download original</a>}
            <button className="danger" onClick={() => onDelete()}>Delete</button>
          </div>
        </div>
      )}
    </div>
  );
}

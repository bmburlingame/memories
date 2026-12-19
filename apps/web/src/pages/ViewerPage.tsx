import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { api } from "../api";

function backupLabel(status: AssetView["backupStatus"]) {
  if (status === "replicated") return "Replicated to Deep Archive";
  if (status === "unavailable") return "Unavailable";
  return "Pending";
}

export function ViewerPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [asset, setAsset] = useState<AssetView | null>(null);
  const [neighbors, setNeighbors] = useState<AssetView[]>([]);
  const [toast, setToast] = useState<{ id: string } | null>(null);
  const [touchX, setTouchX] = useState<number | null>(null);

  async function load(assetId: string) {
    const detail = await api.getAsset(assetId);
    setAsset(detail.asset);
    const page = await api.listAssets(new URLSearchParams({ sort: "captured", order: "desc" }));
    setNeighbors(page.items);
  }

  useEffect(() => {
    if (id) load(id).catch(() => undefined);
  }, [id]);

  const index = neighbors.findIndex((item) => item.id === asset?.id);
  function go(delta: number) {
    const next = neighbors[index + delta];
    if (next) navigate(`/viewer/${next.id}`);
  }

  async function onDelete() {
    if (!asset) return;
    await api.deleteAsset(asset.id);
    setToast({ id: asset.id });
  }

  async function undo() {
    if (!toast) return;
    await api.restoreAsset(toast.id);
    const restored = toast.id;
    setToast(null);
    navigate(`/viewer/${restored}`);
  }

  if (!asset) return <div className="viewer"><p style={{ padding: 24 }}>Loading…</p></div>;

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
          <div>{new Date(asset.capturedAt).toLocaleString()}</div>
        </div>
        <span />
      </header>
      <div className="stage">
        {asset.type === "video" && asset.proxyUrl ? (
          <video src={asset.proxyUrl} poster={asset.posterUrl ?? undefined} controls playsInline />
        ) : asset.previewUrl ? (
          <img src={asset.previewUrl} alt={asset.fileName} />
        ) : (
          <div className="tile" style={{ width: 280 }} />
        )}
      </div>
      <div className="info">
        <dl>
          <dt>Date</dt><dd>{new Date(asset.capturedAt).toLocaleString()}</dd>
          <dt>Folder</dt><dd>Unfiled</dd>
          <dt>File</dt><dd>{asset.fileName} · {asset.byteSize >= 1024 * 1024 ? `${(asset.byteSize / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(asset.byteSize / 1024))} KB`}</dd>
          <dt>Backup</dt><dd>{backupLabel(asset.backupStatus)}. Deep Archive copies are not instantly viewable.</dd>
        </dl>
        <div className="chips">
          <button className="ghost" onClick={() => go(-1)}>Previous</button>
          <button className="ghost" onClick={() => go(1)}>Next</button>
          {asset.originalUrl && <a className="primary" href={asset.originalUrl}>Download original</a>}
          <button className="danger" onClick={() => onDelete()}>Delete</button>
        </div>
      </div>
      {toast && (
        <div className="toast">
          Moved to Trash
          <button className="ghost" onClick={() => undo()}>Undo</button>
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { AssetView, Folder } from "@photovault/shared";
import { api } from "../api";
import { Sheet } from "../components/Sheet";
import { TileGrid } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { errorMessage } from "../format";
import { loadAllAssets } from "../library";
import { useVault } from "../vault";

export function AlbumsPage() {
  const { id } = useParams();
  const { tick } = useVault();
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  async function loadFolders() {
    const result = await api.listFolders();
    setFolders(result.folders.filter((folder) => folder.id !== "UNFILED"));
    setError("");
  }

  useEffect(() => {
    loadFolders().catch((err) => setError(errorMessage(err, "Could not load albums")));
  }, [tick]);

  if (id) return <AlbumView key={id} id={id} name={folders?.find((folder) => folder.id === id)?.name ?? "Album"} />;

  async function createAlbum() {
    if (!name.trim()) return;
    try {
      await api.createFolder(name.trim());
      await loadFolders();
      setName("");
    } catch (err) {
      setError(errorMessage(err, "Could not create album"));
    }
    setCreating(false);
  }

  return (
    <div className="home-page">
      <div className="page-header">
        <h1>Albums</h1>
        <button className="text-btn" type="button" onClick={() => setCreating(true)}>New</button>
      </div>
      {error ? <p className="error-copy">{error}</p> : null}
      <div className="album-list">
        {folders?.map((folder) => <Link key={folder.id} className="album-row" to={`/albums/${folder.id}`}>{folder.name}</Link>)}
      </div>
      {folders && !folders.length && !error ? <p className="muted empty-copy">No albums yet. Create one, then add photos from Timeline.</p> : null}
      {creating ? (
        <Sheet title="New album" onClose={() => setCreating(false)}>
          <form
            className="sheet-form"
            onSubmit={(event) => {
              event.preventDefault();
              createAlbum();
            }}
          >
            <input className="text-input" autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Album name" aria-label="Album name" />
            <button className="primary" type="submit" disabled={!name.trim()}>Create</button>
          </form>
        </Sheet>
      ) : null}
    </div>
  );
}

function AlbumView({ id, name }: { id: string; name: string }) {
  const { tick } = useVault();
  const openViewer = useOpenViewer();
  const [items, setItems] = useState<AssetView[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    loadAllAssets({ folderId: id }).then(setItems).catch((err) => setError(errorMessage(err, "Could not open album")));
  }, [id, tick]);

  return (
    <div className="home-page">
      <Link className="text-btn back-link" to="/albums">‹ Albums</Link>
      <div className="page-header"><h1>{name}</h1></div>
      {error ? <p className="error-copy">{error}</p> : null}
      {items ? <TileGrid items={items} onOpen={(assetId) => openViewer(assetId, items)} /> : null}
      {items && !items.length ? <p className="muted empty-copy">No photos or videos in this album yet.</p> : null}
    </div>
  );
}

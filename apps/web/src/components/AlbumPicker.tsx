import { useEffect, useState } from "react";
import type { Folder } from "@photovault/shared";
import { api } from "../api";
import { errorMessage } from "../format";
import { Sheet } from "./Sheet";

export function AlbumPicker({ ids, onClose, onAdded }: { ids: string[]; onClose: () => void; onAdded: (albumName: string) => void }) {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listFolders()
      .then((result) => setFolders(result.folders.filter((folder) => folder.id !== "UNFILED")))
      .catch((err) => setError(errorMessage(err, "Could not load albums")));
  }, []);

  async function run(getFolder: () => Promise<Folder>) {
    setBusy(true);
    setError("");
    try {
      const folder = await getFolder();
      for (const id of ids) await api.setFolder(id, folder.id);
      onAdded(folder.name);
    } catch (err) {
      setError(errorMessage(err, "Could not add to album"));
      setBusy(false);
    }
  }

  return (
    <Sheet title="Add to album" onClose={onClose}>
      {error ? <p className="error-copy">{error}</p> : null}
      {folders?.map((folder) => (
        <button key={folder.id} type="button" className="sheet-row" disabled={busy} onClick={() => run(async () => folder)}>{folder.name}</button>
      ))}
      {folders && !folders.length ? <p className="muted">No albums yet. Create one below.</p> : null}
      <form
        className="sheet-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) run(async () => (await api.createFolder(name.trim())).folder);
        }}
      >
        <input className="text-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="New album name" aria-label="New album name" />
        <button className="secondary" type="submit" disabled={busy || !name.trim()}>Create and add</button>
      </form>
      <button className="primary" type="button" onClick={onClose}>Cancel</button>
    </Sheet>
  );
}

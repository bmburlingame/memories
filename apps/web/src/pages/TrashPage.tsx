import { useEffect, useState } from "react";
import type { AssetView } from "@photovault/shared";
import { api } from "../api";
import { TileGrid, useSelection } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { errorMessage, plural } from "../format";
import { loadAllTrash } from "../library";
import { useVault } from "../vault";

export function TrashPage() {
  const vault = useVault();
  const openViewer = useOpenViewer();
  const selection = useSelection();
  const [items, setItems] = useState<AssetView[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    loadAllTrash()
      .then((all) => {
        setItems(all);
        setError("");
      })
      .catch((err) => setError(errorMessage(err, "Could not load Trash")));
  }, [vault.tick]);

  const allSelected = Boolean(items?.length) && selection.ids.size === items?.length;

  async function restoreSelected() {
    setBusy(true);
    let restored = 0;
    try {
      for (const id of selection.ids) {
        await api.restoreAsset(id);
        restored += 1;
      }
      selection.clear();
      vault.notify(`${plural(restored, "item")} restored`);
    } catch (err) {
      vault.notify(errorMessage(err, "Could not restore"));
    } finally {
      setBusy(false);
      vault.changed();
    }
  }

  return (
    <div className="home-page">
      <div className="page-header">
        <h1>{selection.active ? `${selection.ids.size} selected` : "Trash"}</h1>
        {selection.active ? (
          <button className="text-btn" type="button" onClick={selection.clear}>Cancel</button>
        ) : (
          <button className="text-btn" type="button" disabled={!items?.length} onClick={() => selection.start()}>Select</button>
        )}
      </div>
      <p className="subtitle">Nothing here is gone for good. Open an item to look at it, or select items to put them back in your library.</p>
      {error ? <p className="error-copy">{error}</p> : null}
      {items?.length ? (
        <>
          <div className="day"><h2>{plural(items.length, "item")} in Trash</h2></div>
          <TileGrid items={items} selection={selection} onOpen={(id) => openViewer(id, items)} />
        </>
      ) : null}
      {items && !items.length && !error ? <p className="muted empty-copy">Trash is empty.</p> : null}
      {selection.active ? (
        <div className="action-bar" role="toolbar" aria-label="Selected items">
          <button type="button" disabled={busy} onClick={() => selection.set(allSelected ? [] : (items ?? []).map((item) => item.id))}>
            {allSelected ? "Deselect all" : "Select all"}
          </button>
          <button type="button" disabled={busy || !selection.ids.size} onClick={restoreSelected}>
            {selection.ids.size ? `Restore ${plural(selection.ids.size, "item")}` : "Restore"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

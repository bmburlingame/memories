import { useCallback, useState } from "react";
import { api } from "../api";
import { errorMessage, plural } from "../format";
import { useVault } from "../vault";
import { Sheet } from "./Sheet";

/** Asks first, then permanently deletes items that are already in Trash. */
export function DeleteForeverSheet({ ids, onClose, onDeleted }: { ids: string[]; onClose: () => void; onDeleted: () => void }) {
  const vault = useVault();
  const [done, setDone] = useState<number | null>(null);
  const busy = done !== null;
  const one = ids.length === 1;
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);

  async function run() {
    let deleted = 0;
    setDone(0);
    try {
      for (const id of ids) {
        await api.purgeAsset(id);
        deleted += 1;
        setDone(deleted);
      }
      vault.notify(`${plural(deleted, "item")} permanently deleted`);
    } catch (err) {
      const reason = errorMessage(err, "Could not delete");
      vault.notify(one ? reason : `Deleted ${deleted} of ${ids.length}. ${reason}`);
    }
    vault.changed();
    if (deleted) onDeleted();
    else onClose();
  }

  return (
    <Sheet title={one ? "Delete this item forever?" : `Delete ${ids.length} items forever?`} onClose={close}>
      <p className="muted">
        {one ? "It" : "They"} will be removed from Photo Vault and can’t be restored from Trash. The locked backup {one ? "copy is" : "copies are"} kept separately and won’t be removed.
      </p>
      <button className="primary danger-btn" type="button" disabled={busy} onClick={run}>
        {busy ? (one ? "Deleting…" : `Deleting ${Math.min(done + 1, ids.length)} of ${ids.length}…`) : "Delete forever"}
      </button>
      <button className="secondary" type="button" autoFocus disabled={busy} onClick={close}>Cancel</button>
    </Sheet>
  );
}

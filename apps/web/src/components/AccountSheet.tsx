import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { signOut } from "../auth";
import { formatBytes } from "../format";
import { loadAllAssets } from "../library";
import { Sheet } from "./Sheet";

export function AccountSheet({ items, onClose, onSelect }: { items: AssetView[]; onClose: () => void; onSelect: () => void }) {
  const navigate = useNavigate();
  const [view, setView] = useState<"account" | "settings">("account");
  const [storage, setStorage] = useState<number | null>(null);

  useEffect(() => {
    const total = (assets: AssetView[]) => assets.reduce((sum, item) => sum + (item.byteSize || 0), 0);
    loadAllAssets({ includeDuplicates: "true" }).then((all) => setStorage(total(all))).catch(() => setStorage(total(items)));
    // Measured once when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const processing = items.filter((item) => item.status === "processing").length;
  const failed = items.some((item) => item.status === "needs_attention" || item.backupStatus === "unavailable");
  const backupLabel = failed ? "Backup error" : processing ? `Processing ${processing}` : "All backed up";

  if (view === "settings") {
    return (
      <Sheet title="Settings" onClose={onClose}>
        <p className="muted">Photo Vault keeps originals in your private library. Deleted items move to Trash and can be restored there.</p>
        <button className="primary" type="button" onClick={onClose}>Done</button>
      </Sheet>
    );
  }

  return (
    <Sheet title="Account" onClose={onClose}>
      <p className="muted">Storage used · {storage == null ? "Calculating…" : formatBytes(storage)}</p>
      <p className="muted">{backupLabel}</p>
      <button className="sheet-row" type="button" onClick={onSelect}>Select</button>
      <Link className="sheet-row" to="/duplicates">Duplicates</Link>
      <Link className="sheet-row" to="/trash">Trash</Link>
      <button className="sheet-row" type="button" onClick={() => setView("settings")}>Settings</button>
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
    </Sheet>
  );
}

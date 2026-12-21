import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AssetView } from "@photovault/shared";
import { api } from "./api";
import { AlbumPicker } from "./components/AlbumPicker";
import { errorMessage, loadGrouping, persistGrouping, plural, type TimelineGrouping } from "./format";

const TOAST_MS = 6000;

interface Toast {
  message: string;
  undoIds: string[];
}

interface Vault {
  /** Changes whenever the library was modified, so lists know to reload. */
  tick: number;
  changed: () => void;
  notify: (message: string) => void;
  /** Reports items already moved to Trash, with Undo. */
  trashed: (ids: string[]) => void;
  moveToTrash: (ids: string[]) => Promise<void>;
  addToAlbum: (ids: string[], onAdded?: () => void) => void;
  grouping: TimelineGrouping;
  setGrouping: (value: TimelineGrouping) => void;
  /** The list a photo was opened from, so the viewer moves through that same list. */
  viewerItems: AssetView[];
  setViewerItems: (items: AssetView[]) => void;
}

const VaultContext = createContext<Vault | null>(null);

export function useVault(): Vault {
  const vault = useContext(VaultContext);
  if (!vault) throw new Error("useVault must be used inside VaultProvider");
  return vault;
}

export function VaultProvider({ children }: { children: ReactNode }) {
  const [tick, setTick] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [picker, setPicker] = useState<{ ids: string[]; onAdded?: () => void } | null>(null);
  const [grouping, setGroupingState] = useState<TimelineGrouping>(loadGrouping);
  const [viewerItems, setViewerItems] = useState<AssetView[]>([]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const changed = useCallback(() => setTick((value) => value + 1), []);
  const notify = useCallback((message: string) => setToast({ message, undoIds: [] }), []);
  const trashed = useCallback((ids: string[]) => {
    if (ids.length) setToast({ message: ids.length === 1 ? "Moved to Trash" : `${plural(ids.length, "item")} moved to Trash`, undoIds: ids });
    changed();
  }, [changed]);
  const moveToTrash = useCallback(async (ids: string[]) => {
    const done: string[] = [];
    try {
      for (const id of ids) {
        await api.deleteAsset(id);
        done.push(id);
      }
    } finally {
      trashed(done);
    }
  }, [trashed]);
  const addToAlbum = useCallback((ids: string[], onAdded?: () => void) => setPicker({ ids, onAdded }), []);
  const setGrouping = useCallback((value: TimelineGrouping) => {
    setGroupingState(value);
    persistGrouping(value);
  }, []);

  async function undo(ids: string[]) {
    setToast(null);
    try {
      // Reverse order puts a main photo back before its copies.
      for (const id of [...ids].reverse()) await api.restoreAsset(id);
    } catch (error) {
      notify(errorMessage(error, "Could not undo"));
    }
    changed();
  }

  const value = useMemo<Vault>(
    () => ({ tick, changed, notify, trashed, moveToTrash, addToAlbum, grouping, setGrouping, viewerItems, setViewerItems }),
    [tick, changed, notify, trashed, moveToTrash, addToAlbum, grouping, setGrouping, viewerItems],
  );

  return (
    <VaultContext.Provider value={value}>
      {children}
      {picker ? (
        <AlbumPicker
          ids={picker.ids}
          onClose={() => setPicker(null)}
          onAdded={(name) => {
            picker.onAdded?.();
            setPicker(null);
            notify(`Added to ${name}`);
            changed();
          }}
        />
      ) : null}
      {toast ? (
        <div className="toast" role="status">
          <span>{toast.message}</span>
          {toast.undoIds.length ? <button type="button" onClick={() => undo(toast.undoIds)}>Undo</button> : null}
          <button type="button" onClick={() => setToast(null)}>OK</button>
        </div>
      ) : null}
    </VaultContext.Provider>
  );
}

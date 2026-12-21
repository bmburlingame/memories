import { useEffect, useState } from "react";
import type { DuplicateGroup } from "../api";
import { Tile } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { errorMessage, formatBytes, plural } from "../format";
import { keepOnly, loadDuplicateGroups } from "../library";
import { useVault } from "../vault";

export function DuplicatesPage() {
  const vault = useVault();
  const openViewer = useOpenViewer();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    loadDuplicateGroups()
      .then((next) => {
        setGroups(next);
        setError("");
      })
      .catch((err) => setError(errorMessage(err, "Could not load duplicates")))
      .finally(() => setBusyId(null));
  }, [vault.tick]);

  async function run(groupId: string, action: () => Promise<string[]>) {
    setBusyId(groupId);
    try {
      vault.trashed(await action());
    } catch (err) {
      vault.notify(errorMessage(err, "Could not move to Trash"));
      vault.changed();
    }
  }

  const copies = groups?.reduce((sum, group) => sum + group.duplicates.length, 0) ?? 0;

  return (
    <div className="home-page">
      <div className="page-header"><h1>Duplicates</h1></div>
      <p className="subtitle">Matching photos are grouped here and only the main one shows on your timeline. Keep the version you want and the rest move to Trash, where you can restore them.</p>
      {error ? <p className="error-copy">{error}</p> : null}
      {!groups && !error ? <span className="spinner" role="status" aria-label="Loading duplicates" /> : null}
      {groups?.length ? <p className="group-summary">{plural(groups.length, "photo")} with {copies} extra {copies === 1 ? "copy" : "copies"}</p> : null}
      {groups?.map((group) => {
        const members = [group.canonical, ...group.duplicates];
        const busy = busyId !== null;
        return (
          <section key={group.canonical.id} className="duplicate-group" aria-label={group.canonical.fileName}>
            <div className="day">
              <h2>{members.length} versions</h2>
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => run(group.canonical.id, () => keepOnly(group, group.canonical.id))}
              >
                {busyId === group.canonical.id ? "Moving…" : `Trash ${group.duplicates.length} extra ${group.duplicates.length === 1 ? "copy" : "copies"}`}
              </button>
            </div>
            <div className="duplicate-row">
              {members.map((item, index) => (
                <figure key={item.id} className="duplicate-item">
                  <Tile item={item} onOpen={() => openViewer(item.id, members)} />
                  <figcaption>
                    <span className={index === 0 ? "tag main-tag" : "tag"}>{index === 0 ? "Main" : "Copy"}</span>
                    <strong title={item.fileName}>{item.fileName}</strong>
                    <span className="muted">{formatBytes(item.byteSize)}{item.width && item.height ? ` · ${item.width} × ${item.height}` : ""}</span>
                    <span className="muted">Uploaded {new Date(item.uploadedAt).toLocaleDateString()}</span>
                  </figcaption>
                  <button className="secondary" type="button" disabled={busy} aria-label={`Keep only ${item.fileName}`} onClick={() => run(group.canonical.id, () => keepOnly(group, item.id))}>Keep only this</button>
                </figure>
              ))}
            </div>
          </section>
        );
      })}
      {groups && !groups.length && !error ? <p className="muted empty-copy">No duplicates to review.</p> : null}
    </div>
  );
}

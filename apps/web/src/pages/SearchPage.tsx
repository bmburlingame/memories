import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { TileGrid } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { errorMessage, matchesQuery } from "../format";
import { loadAllAssets } from "../library";
import { useVault } from "../vault";

export function SearchPage() {
  const { tick } = useVault();
  const openViewer = useOpenViewer();
  // Kept in the URL so returning from the viewer keeps the results.
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const [items, setItems] = useState<AssetView[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    loadAllAssets().then(setItems).catch((err) => setError(errorMessage(err, "Could not search")));
  }, [tick]);

  const visible = useMemo(() => (items ?? []).filter((item) => matchesQuery(item, query)), [items, query]);

  return (
    <div className="home-page">
      <div className="page-header"><h1>Search</h1></div>
      <input
        className="search-field"
        type="search"
        value={query}
        onChange={(event) => setParams(event.target.value ? { q: event.target.value } : {}, { replace: true })}
        placeholder="Search by name, filename, date, or label"
        aria-label="Search"
        autoFocus
      />
      {error ? <p className="error-copy">{error}</p> : null}
      <TileGrid items={visible} onOpen={(id) => openViewer(id, visible)} />
      {items && !visible.length && !error ? (
        <p className="muted empty-copy">{query.trim() ? "No matching photos or videos." : "Search your library by name, filename, or date."}</p>
      ) : null}
    </div>
  );
}

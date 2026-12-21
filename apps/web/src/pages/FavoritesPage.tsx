import { useEffect, useState } from "react";
import type { AssetView } from "@photovault/shared";
import { GroupedTimeline, GroupingToggle } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { errorMessage } from "../format";
import { loadAllAssets } from "../library";
import { useVault } from "../vault";

export function FavoritesPage() {
  const { tick, grouping, setGrouping } = useVault();
  const openViewer = useOpenViewer();
  const [items, setItems] = useState<AssetView[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    loadAllAssets({ favorite: "true" })
      .then((all) => setItems(all.filter((item) => item.favorite)))
      .catch((err) => setError(errorMessage(err, "Could not load favorites")));
  }, [tick]);

  return (
    <div className="home-page">
      <div className="page-header">
        <h1>Favorites</h1>
        <GroupingToggle value={grouping} onChange={setGrouping} />
      </div>
      {error ? <p className="error-copy">{error}</p> : null}
      {items ? <GroupedTimeline key={grouping} items={items} grouping={grouping} onOpen={(id) => openViewer(id, items)} /> : null}
      {items && !items.length && !error ? (
        <p className="muted empty-copy">No favorites yet. Favorite a photo or video from the viewer or select mode.</p>
      ) : null}
    </div>
  );
}

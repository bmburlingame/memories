import { useNavigate } from "react-router-dom";
import type { AssetView } from "@photovault/shared";
import { useVault } from "../vault";

/** Opens the viewer on one photo and lets it move through the list the photo came from. */
export function useOpenViewer() {
  const navigate = useNavigate();
  const { setViewerItems } = useVault();
  return (id: string, items: AssetView[]) => {
    setViewerItems(items);
    navigate(`/viewer/${id}`);
  };
}

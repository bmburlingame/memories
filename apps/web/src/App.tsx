import { useCallback, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { isSignedIn } from "./auth";
import { api } from "./api";
import { Shell } from "./Shell";
import { SignInPage } from "./pages/SignInPage";
import { ViewerPage } from "./pages/ViewerPage";

const TOAST_MS = 6000;

function Guard({ children }: { children: React.ReactNode }) {
  if (!isSignedIn()) return <Navigate to="/signin" replace />;
  return children;
}

function TrashToast({ assetId, onDismiss }: { assetId: string; onDismiss: () => void }) {
  const navigate = useNavigate();

  useEffect(() => {
    const timer = window.setTimeout(onDismiss, TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [assetId, onDismiss]);

  async function undo() {
    await api.restoreAsset(assetId);
    onDismiss();
    navigate(`/viewer/${assetId}`);
  }

  return (
    <div className="toast" role="status">
      Moved to Trash
      <button className="ghost" onClick={() => undo().catch(() => undefined)}>Undo</button>
      <button className="ghost" onClick={onDismiss}>OK</button>
    </div>
  );
}

export function App() {
  const [trashedId, setTrashedId] = useState<string | null>(null);
  const dismissToast = useCallback(() => setTrashedId(null), []);

  return (
    <>
      <Routes>
        <Route path="/signin" element={<SignInPage />} />
        <Route
          path="/viewer/:id"
          element={
            <Guard>
              <ViewerPage onMovedToTrash={setTrashedId} />
            </Guard>
          }
        />
        <Route
          path="/*"
          element={
            <Guard>
              <Shell />
            </Guard>
          }
        />
      </Routes>
      {trashedId && <TrashToast assetId={trashedId} onDismiss={dismissToast} />}
    </>
  );
}

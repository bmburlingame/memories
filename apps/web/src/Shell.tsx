import { useEffect } from "react";
import { NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { shareInboxCount } from "./queue";
import { TimelinePage } from "./pages/TimelinePage";
import { UploadPage } from "./pages/UploadPage";
import { TrashPage } from "./pages/TrashPage";

export function Shell() {
  const navigate = useNavigate();
  const location = useLocation();
  const uploadActive = location.pathname.startsWith("/upload");

  useEffect(() => {
    shareInboxCount().then((count) => {
      if (count > 0) navigate("/upload?from=share", { replace: true });
    }).catch(() => undefined);
  }, [navigate]);

  return (
    <div className="app-shell">
      <nav className="rail">
        <p className="brand">Photo Vault</p>
        <NavLink to="/" end>Timeline</NavLink>
        <NavLink to="/upload">Upload</NavLink>
        <NavLink to="/trash">Trash</NavLink>
      </nav>
      <main className="main">
        <Routes>
          <Route path="/" element={<TimelinePage />} />
          <Route path="/upload" element={<UploadPage />} />
          <Route path="/trash" element={<TrashPage />} />
        </Routes>
      </main>
      <nav className="bottom-bar" aria-label="Primary">
        <NavLink to="/" end className="tab-item">
          <span className="tab-glyph timeline-glyph" aria-hidden="true" />
          Timeline
        </NavLink>
        <NavLink to="/upload" className={`tab-fab ${uploadActive ? "active" : ""}`} aria-label="Upload">
          +
        </NavLink>
        <NavLink to="/trash" className="tab-item">
          <span className="tab-glyph trash-glyph" aria-hidden="true" />
          Trash
        </NavLink>
      </nav>
    </div>
  );
}

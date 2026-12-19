import { NavLink, Route, Routes } from "react-router-dom";
import { TimelinePage } from "./pages/TimelinePage";
import { UploadPage } from "./pages/UploadPage";
import { TrashPage } from "./pages/TrashPage";

export function Shell() {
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
      <nav className="bottom-bar">
        <NavLink to="/" end>Timeline</NavLink>
        <NavLink to="/upload">Upload</NavLink>
        <NavLink to="/trash">Trash</NavLink>
      </nav>
    </div>
  );
}

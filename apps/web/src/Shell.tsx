import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import { AlbumsGlyph, DuplicatesGlyph, HeartGlyph, PeopleGlyph, SearchGlyph, TimelineGlyph, TrashGlyph } from "./components/Glyphs";
import { AlbumsPage } from "./pages/AlbumsPage";
import { DuplicatesPage } from "./pages/DuplicatesPage";
import { FavoritesPage } from "./pages/FavoritesPage";
import { PeoplePage } from "./pages/PeoplePage";
import { SearchPage } from "./pages/SearchPage";
import { TimelinePage } from "./pages/TimelinePage";
import { TrashPage } from "./pages/TrashPage";

export function Shell() {
  return (
    <div className="app-shell">
      <nav className="rail" aria-label="Primary">
        <p className="brand">Photo Vault</p>
        <NavLink to="/" end><TimelineGlyph /> Timeline</NavLink>
        <NavLink to="/albums"><AlbumsGlyph /> Albums</NavLink>
        <NavLink to="/people"><PeopleGlyph /> People</NavLink>
        <NavLink to="/search"><SearchGlyph /> Search</NavLink>
        <NavLink to="/favorites"><HeartGlyph /> Favorites</NavLink>
        <p className="rail-heading">Review</p>
        <NavLink to="/duplicates"><DuplicatesGlyph /> Duplicates</NavLink>
        <NavLink to="/trash"><TrashGlyph /> Trash</NavLink>
      </nav>
      <main className="main">
        <Routes>
          <Route path="/" element={<TimelinePage />} />
          <Route path="/albums" element={<AlbumsPage />} />
          <Route path="/albums/:id" element={<AlbumsPage />} />
          <Route path="/people" element={<PeoplePage />} />
          <Route path="/people/:id" element={<PeoplePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/favorites" element={<FavoritesPage />} />
          <Route path="/duplicates" element={<DuplicatesPage />} />
          <Route path="/trash" element={<TrashPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <nav className="bottom-bar" aria-label="Primary">
        <NavLink to="/" end className="tab-item"><TimelineGlyph />Timeline</NavLink>
        <NavLink to="/albums" className="tab-item"><AlbumsGlyph />Albums</NavLink>
        <NavLink to="/people" className="tab-item"><PeopleGlyph />People</NavLink>
        <NavLink to="/search" className="tab-item"><SearchGlyph />Search</NavLink>
        <NavLink to="/favorites" className="tab-item"><HeartGlyph />Favorites</NavLink>
      </nav>
    </div>
  );
}

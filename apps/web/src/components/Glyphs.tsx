import type { ReactNode } from "react";

function Glyph({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const TimelineGlyph = () => (
  <Glyph>
    <rect x="2" y="2" width="6.5" height="6.5" rx="2" /><rect x="11.5" y="2" width="6.5" height="6.5" rx="2" />
    <rect x="2" y="11.5" width="6.5" height="6.5" rx="2" /><rect x="11.5" y="11.5" width="6.5" height="6.5" rx="2" />
  </Glyph>
);
export const AlbumsGlyph = () => <Glyph><rect x="1.5" y="2.5" width="17" height="15" rx="3" /><rect x="5.5" y="6.5" width="9" height="7" rx="1.5" /></Glyph>;
export const PeopleGlyph = () => <Glyph><circle cx="7.5" cy="6.5" r="3" /><path d="M1.8 16.5a5.7 4.8 0 0 1 11.4 0M13 3.8a3 3 0 0 1 0 5.4M15.2 12.2a5 4.8 0 0 1 3 4.3" /></Glyph>;
export const SearchGlyph = () => <Glyph><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4.5 4.5" /></Glyph>;
export const HeartGlyph = ({ filled = false }: { filled?: boolean }) => (
  <Glyph>
    <path fill={filled ? "currentColor" : "none"} d="M10 17S2.5 12.6 2.5 7.4A3.9 3.9 0 0 1 10 5.8a3.9 3.9 0 0 1 7.5 1.6C17.5 12.6 10 17 10 17Z" />
  </Glyph>
);
export const DuplicatesGlyph = () => <Glyph><rect x="2" y="2" width="11" height="11" rx="2.5" /><path d="M16 7.2a2.4 2.4 0 0 1 2 2.4V15a3 3 0 0 1-3 3H9.6a2.4 2.4 0 0 1-2.4-2" /></Glyph>;
export const TrashGlyph = () => <Glyph><path d="M3 5.5h14M7.5 5.5V3h5v2.5M5 5.5l.8 11.5h8.4L15 5.5M8.3 9v4.5M11.7 9v4.5" /></Glyph>;
export const ProfileGlyph = () => <Glyph><circle cx="10" cy="6.5" r="3.5" fill="currentColor" /><path fill="currentColor" d="M3.5 17a6.5 5 0 0 1 13 0Z" /></Glyph>;
export const GearGlyph = () => <Glyph><circle cx="10" cy="10" r="7" /><circle cx="10" cy="10" r="2.2" fill="currentColor" /></Glyph>;
export const ShareGlyph = () => <Glyph><path d="M10 12.5V2.5M6.5 5.5 10 2.2l3.5 3.3M5.5 9H4v8.5h12V9h-1.5" /></Glyph>;
export const InfoGlyph = () => <Glyph><circle cx="10" cy="10" r="7.5" /><path d="M10 9.2v4.3M10 6.3v.1" /></Glyph>;
export const RestoreGlyph = () => <Glyph><path d="M3 4v4.5h4.5M3.4 8.3A7 7 0 1 1 3 11.5" /></Glyph>;
export const BackGlyph = () => <Glyph><path d="M12.5 3.5 6 10l6.5 6.5" /></Glyph>;
export const ForwardGlyph = () => <Glyph><path d="M7.5 3.5 14 10l-6.5 6.5" /></Glyph>;
export const CloseGlyph = () => <Glyph><path strokeWidth="2.2" d="m4.5 4.5 11 11M15.5 4.5l-11 11" /></Glyph>;
export const MoreGlyph = () => <Glyph><path strokeWidth="3" d="M4 10h.01M10 10h.01M16 10h.01" /></Glyph>;

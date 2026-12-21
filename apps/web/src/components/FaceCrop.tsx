import { useState } from "react";
import type { AssetFace, AssetView } from "@photovault/shared";
import { mediaUrl } from "../format";

const PADDING = 1.5;

/** A round close-up of one face, cut from the photo's preview. */
export function FaceCrop({ asset, face, size }: { asset: AssetView; face: AssetFace; size: number }) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const source = mediaUrl(asset, asset.type === "video" ? "poster" : "preview") ?? mediaUrl(asset, "thumb");
  let style: React.CSSProperties = { opacity: 0 };
  if (natural) {
    const { box } = face;
    const side = Math.min(Math.max(box.width * natural.width, box.height * natural.height) * PADDING, natural.width, natural.height);
    const scale = size / side;
    // Centered on the face, but never past the edge of the photo.
    const place = (center: number, length: number) => -Math.min(Math.max(center * length - side / 2, 0), length - side) * scale;
    style = {
      width: natural.width * scale,
      height: natural.height * scale,
      left: place(box.left + box.width / 2, natural.width),
      top: place(box.top + box.height / 2, natural.height),
    };
  }
  return (
    <span className="face-crop" style={{ width: size, height: size }}>
      {source ? (
        <img
          src={source}
          alt=""
          draggable={false}
          style={style}
          onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        />
      ) : null}
    </span>
  );
}

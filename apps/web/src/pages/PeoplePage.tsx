import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { AssetFace, AssetView, Person } from "@photovault/shared";
import { api } from "../api";
import { FaceCrop } from "../components/FaceCrop";
import { NameSheet } from "../components/NameSheet";
import { TileGrid } from "../components/Tiles";
import { useOpenViewer } from "../components/useOpenViewer";
import { errorMessage, plural } from "../format";
import { loadAllAssets } from "../library";
import { useVault } from "../vault";

interface PersonGroup extends Person {
  cover: { asset: AssetView; face: AssetFace };
  assets: AssetView[];
}

const area = (face: AssetFace) => face.box.width * face.box.height;

function groupPeople(people: Person[], assets: AssetView[]): PersonGroup[] {
  const groups = new Map<string, PersonGroup>();
  const names = new Map(people.map((person) => [person.id, person.name]));
  for (const asset of assets) {
    for (const face of asset.faces ?? []) {
      const group = groups.get(face.personId);
      if (!group) {
        groups.set(face.personId, { id: face.personId, name: names.get(face.personId) ?? "", cover: { asset, face }, assets: [asset] });
        continue;
      }
      if (!group.assets.includes(asset)) group.assets.push(asset);
      if (area(face) > area(group.cover.face)) group.cover = { asset, face };
    }
  }
  return [...groups.values()].sort((a, b) =>
    Number(Boolean(b.name)) - Number(Boolean(a.name)) || b.assets.length - a.assets.length || a.name.localeCompare(b.name));
}

export function PeoplePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { tick } = useVault();
  const openViewer = useOpenViewer();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [assets, setAssets] = useState<AssetView[]>([]);
  const [error, setError] = useState("");
  const [naming, setNaming] = useState<PersonGroup | null>(null);

  useEffect(() => {
    Promise.all([api.listPeople(), loadAllAssets()])
      .then(([result, all]) => {
        setAssets(all);
        setPeople(result.people);
        setError("");
      })
      .catch((err) => setError(errorMessage(err, "Could not load people")));
  }, [tick]);

  const groups = useMemo(() => groupPeople(people ?? [], assets), [people, assets]);
  const active = groups.find((group) => group.id === id);

  const sheet = naming ? (
    <NameSheet
      asset={naming.cover.asset}
      face={naming.cover.face}
      onClose={() => setNaming(null)}
      onSaved={(person) => {
        setNaming(null);
        // Combining groups retires the old one, so follow the name to where the photos went.
        if (id && person.id !== id) navigate(`/people/${person.id}`, { replace: true });
      }}
    />
  ) : null;

  if (id) {
    return (
      <div className="home-page">
        <Link className="text-btn back-link" to="/people">‹ People</Link>
        {error ? <p className="error-copy">{error}</p> : null}
        {active ? (
          <>
            <div className="person-header">
              <FaceCrop key={active.cover.face.id} asset={active.cover.asset} face={active.cover.face} size={72} />
              <div>
                <h1>{active.name || "Unnamed"}</h1>
                <span className="muted">{plural(active.assets.length, "item")}</span>
              </div>
              <button className="secondary" type="button" onClick={() => setNaming(active)}>{active.name ? "Edit name" : "Add name"}</button>
            </div>
            <TileGrid items={active.assets} onOpen={(assetId) => openViewer(assetId, active.assets)} />
          </>
        ) : people ? <p className="muted empty-copy">No photos of this person are in your library.</p> : null}
        {sheet}
      </div>
    );
  }

  return (
    <div className="home-page">
      <div className="page-header"><h1>People</h1></div>
      <p className="subtitle">Faces found by the AI scan, grouped by who they look like. Add a name once and you can search for it, including in photos you upload later.</p>
      {error ? <p className="error-copy">{error}</p> : null}
      {!people && !error ? <span className="spinner" role="status" aria-label="Loading people" /> : null}
      <div className="people-grid">
        {groups.map((group) => (
          <div key={group.id} className="person-card">
            <Link to={`/people/${group.id}`} aria-label={`Photos of ${group.name || "unnamed person"}`}>
              <FaceCrop key={group.cover.face.id} asset={group.cover.asset} face={group.cover.face} size={104} />
            </Link>
            {group.name ? <strong>{group.name}</strong> : <button className="add-name" type="button" onClick={() => setNaming(group)}>Add name</button>}
            <span className="muted">{plural(group.assets.length, "item")}</span>
          </div>
        ))}
      </div>
      {people && !groups.length && !error ? <p className="muted empty-copy">No faces found yet. They appear here after photos are scanned.</p> : null}
      {sheet}
    </div>
  );
}

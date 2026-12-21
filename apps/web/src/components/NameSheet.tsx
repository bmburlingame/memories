import { useEffect, useRef, useState } from "react";
import type { AssetFace, AssetView, Person } from "@photovault/shared";
import { api } from "../api";
import { errorMessage } from "../format";
import { useVault } from "../vault";
import { FaceCrop } from "./FaceCrop";
import { Sheet } from "./Sheet";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Names an individual everywhere, or corrects one face when `allowCorrection` is set. */
export function NameSheet({
  asset,
  face,
  allowCorrection = false,
  onClose,
  onSaved,
}: {
  asset: AssetView;
  face: AssetFace;
  allowCorrection?: boolean;
  onClose: () => void;
  onSaved: (person: Person) => void;
}) {
  const vault = useVault();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [name, setName] = useState("");
  // Typing can start before the current name arrives; what was typed wins.
  const edited = useRef(false);
  const [correcting, setCorrecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.listPeople()
      .then((result) => {
        setPeople(result.people);
        if (!edited.current) setName(result.people.find((person) => person.id === face.personId)?.name ?? "");
      })
      .catch((err) => setError(errorMessage(err, "Could not load people")));
  }, [face.personId]);

  const current = people?.find((person) => person.id === face.personId)?.name ?? "";
  const others = (people ?? []).filter((person) => person.name && person.id !== face.personId);
  const typed = name.trim();
  const existing = others.find((person) => same(person.name, typed));
  const suggestions = others.filter((person) => !existing && (!typed || typed === current || person.name.toLowerCase().includes(typed.toLowerCase()))).slice(0, 6);

  async function save(value: string) {
    setBusy(true);
    setError("");
    try {
      const { person } = correcting ? await api.reassignFace(face.id, value) : await api.renamePerson(face.personId, value);
      vault.notify(person.name ? `Saved as ${person.name}` : correcting ? "Moved to a new unnamed person" : "Name removed");
      vault.changed();
      onSaved(person);
    } catch (err) {
      setError(errorMessage(err, "Could not save the name"));
      setBusy(false);
    }
  }

  const title = correcting ? "Who is this?" : current ? "Edit name" : "Add a name";
  const help = correcting
    ? "This changes only this photo."
    : existing
      ? `All photos in this group will be combined with ${existing.name}.`
      : "The name applies to every photo in this group, and to new photos that match.";

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="name-face"><FaceCrop asset={asset} face={face} size={96} /></div>
      <p className="muted">{help}</p>
      {error ? <p className="error-copy">{error}</p> : null}
      <form
        className="sheet-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed || current || correcting) save(typed);
        }}
      >
        <input className="text-input" autoFocus autoComplete="off" value={name} maxLength={100} onChange={(event) => {
            edited.current = true;
            setName(event.target.value);
          }} placeholder="Name" aria-label="Name" />
        {suggestions.length ? (
          <div className="name-suggestions">
            {suggestions.map((person) => <button key={person.id} className="secondary" type="button" disabled={busy} onClick={() => setName(person.name)}>{person.name}</button>)}
          </div>
        ) : null}
        <button className="primary" type="submit" disabled={busy || !people || (!typed && !current && !correcting)}>
          {correcting && !typed ? "Leave unnamed" : !correcting && !typed && current ? "Remove name" : !correcting && existing ? `Combine with ${existing.name}` : "Save"}
        </button>
      </form>
      {allowCorrection && current && !correcting ? (
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => {
            setCorrecting(true);
            setName("");
          }}
        >
          This isn’t {current}
        </button>
      ) : null}
    </Sheet>
  );
}

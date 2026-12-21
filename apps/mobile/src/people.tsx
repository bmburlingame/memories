import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { api } from "./api";
import { colors } from "./theme";
import { mediaUrl, type AssetFace, type AssetView, type Person } from "./types";

const FACE_PADDING = 1.5;

export interface PersonGroup extends Person {
  cover: { asset: AssetView; face: AssetFace };
  assets: AssetView[];
}

const area = (face: AssetFace) => face.box.width * face.box.height;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Named people first, then whoever appears in the most photos. */
export function groupPeople(people: Person[], assets: AssetView[]): PersonGroup[] {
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

function faceSource(asset: AssetView) {
  for (const kind of [asset.type === "video" ? "poster" : "preview", "thumb"] as const) {
    const uri = mediaUrl(asset, kind);
    // Signed URLs change on every load, so cache by the photo, sharing the viewer’s copy.
    if (uri) return { uri, cacheKey: `${asset.id}-${kind}` };
  }
  return null;
}

/** A round close-up of one face, cut from the photo's preview. */
export function FaceCrop({ asset, face, size }: { asset: AssetView; face: AssetFace; size: number }) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const source = faceSource(asset);
  let placement: object = { width: size, height: size, opacity: 0 };
  if (natural) {
    const { box } = face;
    const side = Math.min(Math.max(box.width * natural.width, box.height * natural.height) * FACE_PADDING, natural.width, natural.height);
    const scale = size / side;
    // Centered on the face, but never past the edge of the photo.
    const place = (center: number, length: number) => -Math.min(Math.max(center * length - side / 2, 0), length - side) * scale;
    placement = {
      width: natural.width * scale,
      height: natural.height * scale,
      left: place(box.left + box.width / 2, natural.width),
      top: place(box.top + box.height / 2, natural.height),
    };
  }
  return (
    <View style={[styles.crop, { width: size, height: size, borderRadius: size / 2 }]}>
      {source ? (
        <Image
          source={source}
          style={[styles.cropImage, placement]}
          contentFit="fill"
          onLoad={({ source: loaded }) => {
            if (loaded.width > 0 && loaded.height > 0) setNatural({ width: loaded.width, height: loaded.height });
          }}
        />
      ) : null}
    </View>
  );
}

export interface NameTarget {
  asset: AssetView;
  face: AssetFace;
  /** Set to move just these faces to someone else, instead of naming the whole group. */
  moveFaceIds?: string[];
  photoCount?: number;
}

/** Names an individual everywhere, or moves chosen faces to a different person. */
export function NameSheet({
  target,
  allowCorrection = false,
  onClose,
  onChanged,
  onSaved,
}: {
  target: NameTarget;
  allowCorrection?: boolean;
  onClose: () => void;
  onChanged: () => void;
  onSaved: (person: Person) => void;
}) {
  const { asset, face } = target;
  const [people, setPeople] = useState<Person[] | null>(null);
  const [name, setName] = useState("");
  // Typing can start before the current name arrives; what was typed wins.
  const edited = useRef(Boolean(target.moveFaceIds));
  const [moveIds, setMoveIds] = useState(target.moveFaceIds ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api.listPeople()
      .then((result) => {
        if (cancelled) return;
        setPeople(result.people);
        if (!edited.current) setName(result.people.find((person) => person.id === face.personId)?.name ?? "");
      })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not load people"); });
    return () => { cancelled = true; };
  }, [face.personId]);

  const moving = moveIds !== null;
  const current = people?.find((person) => person.id === face.personId)?.name ?? "";
  const others = (people ?? []).filter((person) => person.name && person.id !== face.personId);
  const typed = name.trim();
  const existing = others.find((person) => same(person.name, typed));
  const suggestions = others
    .filter((person) => !existing && (!typed || typed === current || person.name.toLowerCase().includes(typed.toLowerCase())))
    .slice(0, 6);
  // Several faces left unnamed would each become a separate person.
  const canLeaveUnnamed = moveIds?.length === 1;
  const canSave = Boolean(people) && !busy && (moving ? Boolean(typed) || canLeaveUnnamed : Boolean(typed || current));

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError("");
    let moved = 0;
    try {
      let person: Person | null = null;
      if (moveIds) {
        // One at a time, so a new name is created once and then reused.
        for (const id of moveIds) {
          person = (await api.reassignFace(id, typed)).person;
          moved += 1;
        }
      } else {
        person = (await api.renamePerson(face.personId, typed)).person;
      }
      onChanged();
      if (person) onSaved(person);
    } catch (err) {
      if (moved) onChanged();
      const reason = err instanceof Error ? err.message : "Could not save the name";
      setError(moved && moveIds ? `Moved ${moved} of ${moveIds.length}. ${reason}` : reason);
      setBusy(false);
    }
  }

  const count = target.photoCount ?? 1;
  const title = moving ? (count > 1 ? `Who is in these ${count} photos?` : "Who is this?") : current ? "Edit name" : "Add a name";
  const help = moving
    ? count > 1 ? "Only the photos you selected will move." : "This changes only this photo."
    : existing
      ? `All photos in this group will be combined with ${existing.name}.`
      : "The name applies to every photo in this group, and to new photos that match.";
  const action = busy ? "Saving…"
    : moving && !typed && canLeaveUnnamed ? "Leave unnamed"
    : !moving && !typed && current ? "Remove name"
    : !moving && existing ? `Combine with ${existing.name}`
    : "Save";

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={styles.scrim} onPress={onClose} accessible={false}>
          <Pressable style={styles.card} onPress={() => undefined} accessible={false}>
            <View style={styles.sheetFace}><FaceCrop key={face.id} asset={asset} face={face} size={88} /></View>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.copy}>{help}</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={(value) => {
                edited.current = true;
                setName(value);
              }}
              placeholder="Name"
              placeholderTextColor={colors.navySoft}
              accessibilityLabel="Name"
              autoCapitalize="words"
              autoCorrect={false}
              maxLength={100}
              returnKeyType="done"
              onSubmitEditing={save}
            />
            {suggestions.length ? (
              <View style={styles.suggestions}>
                {suggestions.map((person) => (
                  <Pressable
                    key={person.id}
                    style={styles.suggestion}
                    disabled={busy}
                    onPress={() => {
                      edited.current = true;
                      setName(person.name);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={person.name}
                  >
                    <Text style={styles.suggestionLabel}>{person.name}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Pressable style={[styles.primary, !canSave && styles.disabled]} disabled={!canSave} onPress={save} accessibilityRole="button" accessibilityLabel={action}>
              <Text style={styles.primaryLabel}>{action}</Text>
            </Pressable>
            {allowCorrection && current && !moving ? (
              <Pressable
                style={styles.textButton}
                disabled={busy}
                onPress={() => {
                  edited.current = true;
                  setMoveIds([face.id]);
                  setName("");
                }}
                accessibilityRole="button"
                accessibilityLabel={`This isn’t ${current}`}
              >
                <Text style={styles.textButtonLabel}>This isn’t {current}</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.textButton} onPress={onClose} accessibilityRole="button" accessibilityLabel="Cancel">
              <Text style={styles.textButtonLabel}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  crop: { overflow: "hidden", backgroundColor: colors.tileBlue },
  cropImage: { position: "absolute" },
  scrim: { flex: 1, backgroundColor: "rgba(16,24,40,0.35)", justifyContent: "flex-end", padding: 20 },
  card: { backgroundColor: colors.white, borderRadius: 20, padding: 20, gap: 8 },
  sheetFace: { alignItems: "center" },
  title: { fontSize: 22, color: colors.navy, fontWeight: "700" },
  copy: { color: colors.navySoft },
  error: { color: colors.danger },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, backgroundColor: colors.white, color: colors.navy, fontSize: 16, minHeight: 44 },
  suggestions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  suggestion: { minHeight: 44, borderRadius: 999, paddingHorizontal: 16, backgroundColor: colors.track, alignItems: "center", justifyContent: "center" },
  suggestionLabel: { color: colors.navy, fontWeight: "600" },
  primary: { marginTop: 8, backgroundColor: colors.navy, borderRadius: 999, minHeight: 44, alignItems: "center", justifyContent: "center" },
  primaryLabel: { color: colors.white, fontWeight: "700" },
  disabled: { opacity: 0.4 },
  textButton: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  textButtonLabel: { color: colors.navy, fontWeight: "600" },
});

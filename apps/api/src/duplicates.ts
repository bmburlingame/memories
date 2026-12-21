import type { Asset } from "@photovault/shared";
import type { Catalog } from "./catalog.js";
import { normalizeAsset } from "./catalog.js";

export async function attachExactDuplicate(catalog: Catalog, asset: Asset): Promise<Asset> {
  const lock = await catalog.putHashLock(asset.sha256, asset.id);
  if (lock === "created") {
    const canonical = normalizeAsset({
      ...asset,
      canonicalId: asset.id,
      duplicateOf: null,
      hiddenFromLibrary: false,
    });
    await catalog.putAsset(canonical);
    return canonical;
  }

  const existing = await catalog.getHash(asset.sha256);
  const canonicalId = existing?.assetId ?? asset.id;
  if (canonicalId === asset.id) {
    await catalog.putAsset(asset);
    return asset;
  }

  const duplicate = normalizeAsset({
    ...asset,
    canonicalId,
    duplicateOf: canonicalId,
    hiddenFromLibrary: true,
    hasDuplicates: false,
    duplicateCount: 0,
  });
  await catalog.putAsset(duplicate);
  await markCanonicalHasDuplicate(catalog, canonicalId);
  return duplicate;
}

export async function attachPerceptualDuplicate(catalog: Catalog, asset: Asset): Promise<Asset> {
  if (!asset.perceptualHash || asset.duplicateOf) return asset;
  const lock = await catalog.putPerceptualHashLock(asset.perceptualHash, asset.canonicalId || asset.id);
  if (lock === "created") return asset;
  const existing = await catalog.getPerceptualHash(asset.perceptualHash);
  if (!existing || existing.assetId === asset.id || existing.assetId === asset.canonicalId) return asset;
  const canonical = await catalog.getAsset(existing.assetId);
  const canonicalId = canonical?.canonicalId || existing.assetId;
  if (canonicalId === asset.id) return asset;
  const duplicate = normalizeAsset({
    ...asset,
    canonicalId,
    duplicateOf: canonicalId,
    hiddenFromLibrary: true,
  });
  await catalog.putAsset(duplicate);
  await markCanonicalHasDuplicate(catalog, canonicalId);
  return duplicate;
}

export async function markCanonicalHasDuplicate(catalog: Catalog, canonicalId: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const canonical = await catalog.getAsset(canonicalId);
    if (!canonical) {
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      continue;
    }
    const duplicates = await catalog.listDuplicates(canonicalId);
    const live = duplicates.filter((item) => !item.deletedAt);
    await catalog.putAsset({
      ...canonical,
      canonicalId: canonical.id,
      duplicateOf: null,
      hiddenFromLibrary: false,
      hasDuplicates: live.length > 0,
      duplicateCount: live.length,
    });
    return;
  }
}

export async function promoteDuplicateIfNeeded(catalog: Catalog, deleted: Asset): Promise<void> {
  if (deleted.duplicateOf) {
    await markCanonicalHasDuplicate(catalog, deleted.duplicateOf);
    return;
  }
  if (!deleted.hasDuplicates && deleted.duplicateCount === 0) return;
  const duplicates = (await catalog.listDuplicates(deleted.id)).filter((item) => !item.deletedAt);
  const next = duplicates[0];
  if (!next) {
    await catalog.putAsset({ ...deleted, hasDuplicates: false, duplicateCount: 0 });
    return;
  }
  const remaining = duplicates.slice(1);
  const promoted = normalizeAsset({
    ...next,
    canonicalId: next.id,
    duplicateOf: null,
    hiddenFromLibrary: false,
    hasDuplicates: remaining.length > 0,
    duplicateCount: remaining.length,
  });
  await catalog.putAsset(promoted);
  await catalog.setHash(promoted.sha256, promoted.id);
  if (promoted.perceptualHash) await catalog.setPerceptualHash(promoted.perceptualHash, promoted.id);
  for (const extra of remaining) {
    await catalog.putAsset({
      ...extra,
      canonicalId: promoted.id,
      duplicateOf: promoted.id,
      hiddenFromLibrary: true,
    });
  }
}

async function liveMainFor(catalog: Catalog, asset: Asset): Promise<Asset | null> {
  const candidates = [asset.duplicateOf];
  candidates.push((await catalog.getHash(asset.sha256))?.assetId ?? null);
  if (asset.perceptualHash) candidates.push((await catalog.getPerceptualHash(asset.perceptualHash))?.assetId ?? null);
  for (const id of candidates) {
    if (!id || id === asset.id) continue;
    const found = await catalog.getAsset(id);
    if (found && !found.deletedAt && !found.duplicateOf) return found;
  }
  return null;
}

/**
 * Puts a restored asset back into its duplicate group. Without this a restored copy keeps pointing at whatever
 * photo it used to duplicate, and stays hidden everywhere if that photo is in Trash.
 */
export async function rejoinDuplicateGroup(catalog: Catalog, restored: Asset): Promise<Asset> {
  const main = await liveMainFor(catalog, restored);

  if (restored.duplicateOf && main) {
    if (main.id !== restored.duplicateOf) {
      await catalog.putAsset({ ...restored, canonicalId: main.id, duplicateOf: main.id, hiddenFromLibrary: true });
    }
    await markCanonicalHasDuplicate(catalog, main.id);
    return (await catalog.getAsset(restored.id)) ?? restored;
  }

  // The restored asset leads the group: either nothing else is live, or a copy was promoted while it was in Trash.
  await catalog.putAsset({ ...restored, canonicalId: restored.id, duplicateOf: null, hiddenFromLibrary: false });
  if (main) {
    const copies = (await catalog.listDuplicates(main.id)).filter((item) => !item.deletedAt && item.id !== restored.id);
    for (const copy of [main, ...copies]) {
      await catalog.putAsset({
        ...copy,
        canonicalId: restored.id,
        duplicateOf: restored.id,
        hiddenFromLibrary: true,
        hasDuplicates: false,
        duplicateCount: 0,
      });
    }
  }
  await catalog.setHash(restored.sha256, restored.id);
  if (restored.perceptualHash) await catalog.setPerceptualHash(restored.perceptualHash, restored.id);
  await markCanonicalHasDuplicate(catalog, restored.id);
  return (await catalog.getAsset(restored.id)) ?? restored;
}

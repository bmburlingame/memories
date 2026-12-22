import { scanSearchText, type Asset } from "./index.js";

/** Position of a face as fractions of the image width and height. */
export interface FaceBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DetectedFace {
  id: string;
  box: FaceBox;
  confidence: number;
}

export interface AssetFace extends DetectedFace {
  personId: string;
}

/** One individual. The name is empty until someone adds it. */
export interface Person {
  id: string;
  name: string;
}

interface FaceRecord {
  id: string;
  assetId: string;
  personId: string;
}

export interface Row {
  pk: string;
  sk: string;
  [key: string]: unknown;
}

/** The few key-value operations people need, so the API, the processing worker, and tests can each supply storage. */
export interface RowStore {
  get(pk: string, sk: string): Promise<Row | null>;
  put(row: Row): Promise<void>;
  delete(pk: string, sk: string): Promise<void>;
  query(pk: string): Promise<Row[]>;
}

export interface FaceEngine {
  detect(): Promise<DetectedFace[]>;
  /** Faces seen before that look like this one. */
  similar(faceId: string): Promise<{ faceId: string; similarity: number }[]>;
}

export interface AssetAccess {
  getAsset(id: string): Promise<Asset | null>;
  putAsset(asset: Asset): Promise<void>;
}

export class MemoryRows implements RowStore {
  private rows = new Map<string, Row>();

  async get(pk: string, sk: string) {
    return this.rows.get(`${pk}|${sk}`) ?? null;
  }

  async put(row: Row) {
    this.rows.set(`${row.pk}|${row.sk}`, { ...row });
  }

  async delete(pk: string, sk: string) {
    this.rows.delete(`${pk}|${sk}`);
  }

  async query(pk: string) {
    return [...this.rows.values()].filter((row) => row.pk === pk);
  }
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class PeopleStore {
  constructor(private readonly rows: RowStore) {}

  async listPeople(): Promise<Person[]> {
    const rows = await this.rows.query("PEOPLE");
    return rows
      .map((row) => ({ id: String(row.personId), name: String(row.name ?? "") }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async getPerson(id: string): Promise<Person | null> {
    const row = await this.rows.get("PEOPLE", `PERSON#${id}`);
    return row ? { id, name: String(row.name ?? "") } : null;
  }

  async putPerson(person: Person): Promise<void> {
    await this.rows.put({ pk: "PEOPLE", sk: `PERSON#${person.id}`, personId: person.id, name: person.name });
  }

  private async deletePerson(id: string): Promise<void> {
    await this.rows.delete("PEOPLE", `PERSON#${id}`);
  }

  async getFace(id: string): Promise<FaceRecord | null> {
    const row = await this.rows.get(`FACE#${id}`, "META");
    return row ? { id, assetId: String(row.assetId), personId: String(row.personId) } : null;
  }

  private async facesOf(personId: string): Promise<FaceRecord[]> {
    const rows = await this.rows.query(`PERSON#${personId}`);
    return rows.map((row) => ({ id: String(row.faceId), assetId: String(row.assetId), personId }));
  }

  private async putFace(face: FaceRecord): Promise<void> {
    const values = { faceId: face.id, assetId: face.assetId, personId: face.personId };
    await this.rows.put({ pk: `PERSON#${face.personId}`, sk: `FACE#${face.id}`, ...values });
    await this.rows.put({ pk: `FACE#${face.id}`, sk: "META", ...values });
  }

  private async moveFaces(faces: FaceRecord[], personId: string): Promise<void> {
    for (const face of faces) {
      if (face.personId === personId) continue;
      await this.putFace({ ...face, personId });
      await this.rows.delete(`PERSON#${face.personId}`, `FACE#${face.id}`);
    }
  }

  /** Finds the faces in an asset and assigns each to the individual it matches, or to a new unnamed one. */
  async recognize(engine: FaceEngine, assetId: string): Promise<AssetFace[]> {
    const detected = await engine.detect();
    if (!detected.length) return [];
    const people = new Map((await this.listPeople()).map((person) => [person.id, person]));
    const faces: AssetFace[] = [];
    for (const face of detected) {
      const matches = [...(await engine.similar(face.id))].sort((a, b) => b.similarity - a.similarity);
      let match: Person | undefined;
      for (const { faceId } of matches) {
        const known = faceId === face.id ? null : await this.getFace(faceId);
        const person = known ? people.get(known.personId) : undefined;
        if (!person) continue;
        // A named individual is a better answer than an unnamed group that also looks similar.
        if (person.name) {
          match = person;
          break;
        }
        match ??= person;
      }
      if (!match) {
        match = { id: crypto.randomUUID(), name: "" };
        people.set(match.id, match);
        await this.putPerson(match);
      }
      await this.putFace({ id: face.id, assetId, personId: match.id });
      faces.push({ ...face, personId: match.id });
    }
    return faces;
  }

  /** Names everyone in a group. Reusing an existing name combines the two groups. */
  async rename(assets: AssetAccess, personId: string, name: string): Promise<Person | null> {
    const person = await this.getPerson(personId);
    if (!person) return null;
    const faces = await this.facesOf(personId);
    const next = name.trim();
    const existing = next ? (await this.listPeople()).find((other) => other.id !== personId && sameName(other.name, next)) : undefined;
    const result = existing ?? { id: personId, name: next };
    if (existing) {
      await this.moveFaces(faces, existing.id);
      await this.deletePerson(personId);
    } else {
      await this.putPerson(result);
    }
    await this.refreshAssets(assets, faces);
    return result;
  }

  /** Corrects one face. An empty name moves it to a new unnamed group. */
  async reassignFace(assets: AssetAccess, faceId: string, name: string): Promise<Person | null> {
    const face = await this.getFace(faceId);
    if (!face) return null;
    const next = name.trim();
    let target = next ? (await this.listPeople()).find((person) => sameName(person.name, next)) : undefined;
    if (!target) {
      target = { id: crypto.randomUUID(), name: next };
      await this.putPerson(target);
    }
    await this.moveFaces([face], target.id);
    if (target.id !== face.personId && !(await this.facesOf(face.personId)).length) await this.deletePerson(face.personId);
    await this.refreshAssets(assets, [face]);
    return target;
  }

  /** Drops faces whose photo is gone, and anyone who no longer appears in any photo. */
  async forgetFaces(faceIds: string[]): Promise<void> {
    for (const id of faceIds) {
      const face = await this.getFace(id);
      if (!face) continue;
      await this.rows.delete(`PERSON#${face.personId}`, `FACE#${id}`);
      if (!(await this.facesOf(face.personId)).length) await this.deletePerson(face.personId);
      await this.rows.delete(`FACE#${id}`, "META");
    }
  }

  /** Search text for an asset, including the names of everyone in it. */
  async searchText(asset: Pick<Asset, "scan" | "fileName">, faces: AssetFace[] | null): Promise<string> {
    if (!faces?.length) return scanSearchText(asset.scan, asset.fileName);
    const names = new Map((await this.listPeople()).map((person) => [person.id, person.name]));
    return scanSearchText(asset.scan, asset.fileName, [...new Set(faces.map((face) => names.get(face.personId) ?? ""))]);
  }

  private async refreshAssets(assets: AssetAccess, changed: FaceRecord[]): Promise<void> {
    for (const assetId of new Set(changed.map((face) => face.assetId))) {
      const asset = await assets.getAsset(assetId);
      if (!asset?.faces) continue;
      const faces: AssetFace[] = [];
      for (const face of asset.faces) {
        const record = await this.getFace(face.id);
        faces.push({ ...face, personId: record?.personId ?? face.personId });
      }
      await assets.putAsset({ ...asset, faces, searchText: await this.searchText(asset, faces) });
    }
  }
}

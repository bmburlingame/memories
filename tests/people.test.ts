import { describe, expect, it } from "vitest";
import { MemoryRows, PeopleStore, type FaceEngine } from "../packages/shared/src/index.ts";
import { VaultApp } from "../apps/api/src/app.ts";
import { newAsset } from "../apps/api/src/catalog.ts";
import { MemoryCatalog } from "../apps/api/src/memory-catalog.ts";
import { MemoryObjectStore } from "../apps/api/src/s3.ts";
import { rekognitionFaces } from "../apps/processing/src/rekognition-faces.ts";

const box = { left: 0.1, top: 0.1, width: 0.2, height: 0.3 };

function setup() {
  const catalog = new MemoryCatalog();
  const people = new PeopleStore(new MemoryRows());
  const vault = new VaultApp(catalog, new MemoryObjectStore(), { mediaBaseUrl: "", cookieDomain: "", keyPairId: "", privateKeyPem: "" }, people);
  const looks = new Map<string, string>();

  /** Adds a scanned photo. Faces with the same letter look alike. */
  async function scan(id: string, ...who: string[]) {
    const engine: FaceEngine = {
      detect: async () => who.map((look, index) => {
        looks.set(`${id}-${index}`, look);
        return { id: `${id}-${index}`, box, confidence: 99 };
      }),
      similar: async (faceId) => [...looks]
        .filter(([other, look]) => other !== faceId && look === looks.get(faceId))
        .map(([other]) => ({ faceId: other, similarity: 98 })),
    };
    const asset = newAsset({
      id, type: "photo", originalKey: `originals/2026/12/${id}.jpg`, sha256: id.padEnd(64, "0"),
      capturedAt: "2026-12-19T12:00:00.000Z", uploadedAt: "2026-12-19T12:00:00.000Z",
      byteSize: 10, fileName: `${id}.jpg`, contentType: "image/jpeg", ext: "jpg", status: "ready",
    });
    const faces = await people.recognize(engine, id);
    await catalog.putAsset({ ...asset, faces, searchText: await people.searchText(asset, faces) });
    return faces;
  }

  const post = (path: string, name: string) => vault.handle({ method: "POST", path, query: {}, body: { name } });
  const search = async (q: string) => {
    const result = await vault.handle({ method: "GET", path: "/api/assets", query: { q }, body: {} });
    return (result.body as { items: { id: string }[] }).items.map((item) => item.id).sort();
  };
  return { catalog, people, vault, scan, post, search };
}

describe("people", () => {
  it("groups matching faces, and a name makes existing and future photos searchable", async () => {
    const { people, scan, post, search } = setup();
    const [first] = await scan("one", "a");
    const [again, other] = await scan("two", "a", "b");
    expect(again.personId).toBe(first.personId);
    expect(other.personId).not.toBe(first.personId);

    expect((await post(`/api/people/${first.personId}`, " Ana Ruiz ")).body).toEqual({ person: { id: first.personId, name: "Ana Ruiz" } });
    expect(await search("ana")).toEqual(["one", "two"]);

    await scan("three", "a");
    expect(await search("ana ruiz")).toEqual(["one", "three", "two"]);
    expect(await people.listPeople()).toHaveLength(2);
  });

  it("combines two groups when they are given the same name", async () => {
    const { catalog, people, scan, post, search } = setup();
    const [a] = await scan("one", "a");
    const [b] = await scan("two", "b");
    await post(`/api/people/${a.personId}`, "Ana");
    await post(`/api/people/${b.personId}`, "ana");
    expect(await people.listPeople()).toEqual([{ id: a.personId, name: "Ana" }]);
    expect((await catalog.getAsset("two"))?.faces?.[0].personId).toBe(a.personId);
    expect(await search("ana")).toEqual(["one", "two"]);
    expect((await scan("three", "b"))[0].personId).toBe(a.personId);
  });

  it("corrects a single face without renaming the rest of the group", async () => {
    const { people, scan, post, search } = setup();
    const [first] = await scan("one", "a");
    const [wrong] = await scan("two", "a");
    await post(`/api/people/${first.personId}`, "Ana");
    await post(`/api/faces/${wrong.id}/person`, "Ben");
    expect(await search("ana")).toEqual(["one"]);
    expect(await search("ben")).toEqual(["two"]);

    await post(`/api/faces/${wrong.id}/person`, "");
    expect(await search("ben")).toEqual([]);
    expect((await people.listPeople()).map((person) => person.name)).toEqual(["", "Ana"]);
  });

  it("reports unknown people and faces", async () => {
    const { post } = setup();
    expect((await post("/api/people/missing", "Ana")).status).toBe(404);
    expect((await post("/api/faces/missing/person", "Ana")).status).toBe(404);
  });

  it("maps Rekognition results and retries a face that is not searchable yet", async () => {
    let searches = 0;
    const client = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        expect(command.input.CollectionId).toBe("faces");
        if (command.constructor.name === "IndexFacesCommand") {
          return { FaceRecords: [{ Face: { FaceId: "f1", Confidence: 97, BoundingBox: { Left: 0.1, Top: 0.1, Width: 0.2, Height: 0.3 } } }] };
        }
        searches += 1;
        if (searches === 1) throw Object.assign(new Error("not found"), { name: "InvalidParameterException" });
        return { FaceMatches: [{ Similarity: 95, Face: { FaceId: "f0" } }] };
      },
    };
    const engine = rekognitionFaces({ collectionId: "faces", assetId: "one", image: Buffer.from("x") }, client as never);
    expect(await engine.detect()).toEqual([{ id: "f1", confidence: 97, box }]);
    expect(await engine.similar("f1")).toEqual([{ faceId: "f0", similarity: 95 }]);
  });
});

import type { FaceEngine } from "@photovault/shared";

const seen = new Map<string, string>();

/**
 * Development stand-in for face recognition. There is no detector locally, so the file name says who is in the
 * picture: "person-a-person-b-beach.jpg" has two faces, and "person-a" matches in every other file.
 */
export function localDevFaces(assetId: string, fileName: string): FaceEngine {
  const keys = [...fileName.toLowerCase().matchAll(/person-([a-z0-9]+)/g)].map((match) => match[1]);
  return {
    async detect() {
      return keys.map((key, index) => {
        const id = `${assetId}.${index}`;
        seen.set(id, key);
        const slot = 1 / keys.length;
        return { id, confidence: 99, box: { left: slot * index + slot * 0.3, top: 0.25, width: slot * 0.4, height: 0.4 } };
      });
    },
    async similar(faceId) {
      const key = seen.get(faceId);
      return [...seen].filter(([id, other]) => id !== faceId && other === key).map(([id]) => ({ faceId: id, similarity: 99 }));
    },
  };
}

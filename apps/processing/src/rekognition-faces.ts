import { IndexFacesCommand, RekognitionClient, SearchFacesCommand } from "@aws-sdk/client-rekognition";
import type { FaceEngine } from "@photovault/shared";

const MATCH_THRESHOLD = 90;
const MAX_FACES = 50;
const SEARCH_ATTEMPTS = 4;

export function rekognitionFaces(
  options: { collectionId: string; assetId: string; image: Buffer },
  client: Pick<RekognitionClient, "send"> = new RekognitionClient({}),
): FaceEngine {
  const { collectionId, assetId, image } = options;
  return {
    async detect() {
      const result = await client.send(new IndexFacesCommand({
        CollectionId: collectionId,
        Image: { Bytes: image },
        ExternalImageId: assetId,
        MaxFaces: MAX_FACES,
        QualityFilter: "AUTO",
      }));
      return (result.FaceRecords ?? []).flatMap(({ Face: face }) => {
        const box = face?.BoundingBox;
        if (!face?.FaceId || !box) return [];
        return [{
          id: face.FaceId,
          confidence: Number(face.Confidence ?? 0),
          box: { left: box.Left ?? 0, top: box.Top ?? 0, width: box.Width ?? 0, height: box.Height ?? 0 },
        }];
      });
    },
    async similar(faceId) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          const result = await client.send(new SearchFacesCommand({
            CollectionId: collectionId,
            FaceId: faceId,
            FaceMatchThreshold: MATCH_THRESHOLD,
            MaxFaces: MAX_FACES,
          }));
          return (result.FaceMatches ?? []).flatMap((match) =>
            match.Face?.FaceId ? [{ faceId: match.Face.FaceId, similarity: Number(match.Similarity ?? 0) }] : []);
        } catch (error) {
          // A face that was just indexed can take a moment to become searchable.
          if ((error as { name?: string }).name !== "InvalidParameterException" || attempt === SEARCH_ATTEMPTS) throw error;
          await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
        }
      }
    },
  };
}

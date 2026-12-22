import { DeleteFacesCommand, RekognitionClient } from "@aws-sdk/client-rekognition";
import type { APIGatewayProxyHandlerV2 } from "aws-lambda";
import { PeopleStore } from "@photovault/shared";
import { VaultApp } from "./app.js";
import { DynamoCatalog } from "./dynamo-catalog.js";
import { DeviceUploads } from "./device-uploads.js";
import { DynamoRows } from "./dynamo-rows.js";
import { loadPrivateKey } from "./cookies.js";
import { fetchGooglePhotosMedia } from "./google-photos-media.js";
import { AwsObjectStore } from "./s3.js";

const LAMBDA_PROXY_LIMIT = 5_500_000;

let cached: VaultApp | null = null;
let privateKeyPem = "";

async function eraseFaces(faceIds: string[]): Promise<void> {
  const collection = process.env.FACE_COLLECTION;
  if (!collection) throw new Error("FACE_COLLECTION is not configured");
  await new RekognitionClient({}).send(new DeleteFacesCommand({ CollectionId: collection, FaceIds: faceIds }));
}

async function getApp(): Promise<VaultApp> {
  if (cached) return cached;
  const table = process.env.TABLE_NAME ?? "photovault";
  const bucket = process.env.ORIGINALS_BUCKET ?? "";
  const derivedBucket = process.env.DERIVED_BUCKET ?? "";
  if (!privateKeyPem && process.env.CLOUDFRONT_PRIVATE_KEY_ARN) {
    privateKeyPem = await loadPrivateKey(process.env.CLOUDFRONT_PRIVATE_KEY_ARN);
  }
  const rows = new DynamoRows(table);
  cached = new VaultApp(new DynamoCatalog(table), new AwsObjectStore(bucket, undefined, derivedBucket), {
    mediaBaseUrl: process.env.CLOUDFRONT_DOMAIN
      ? `https://${process.env.CLOUDFRONT_DOMAIN}`
      : "",
    cookieDomain: process.env.COOKIE_DOMAIN ?? "",
    keyPairId: process.env.CLOUDFRONT_KEY_PAIR_ID ?? "",
    privateKeyPem,
  }, new PeopleStore(rows), eraseFaces, new DeviceUploads(rows));
  return cached;
}

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  if (event.requestContext.http.method === "POST" && event.rawPath.endsWith("/google-photos/media")) {
    const body = event.body ? JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body) as { url?: string } : {};
    const token = event.headers["x-google-access-token"] ?? event.headers["X-Google-Access-Token"] ?? "";
    const upstream = await fetchGooglePhotosMedia(String(body.url ?? ""), token);
    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    if (!upstream.ok || contentType.includes("application/json")) {
      return {
        statusCode: upstream.status,
        headers: { "content-type": "application/json" },
        body: await upstream.text(),
      };
    }
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (bytes.length > LAMBDA_PROXY_LIMIT) {
      return {
        statusCode: 413,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "This Google Photos file is too large to download through the API. Share it from the Google Photos app on Android, or upload the original file." }),
      };
    }
    return {
      statusCode: 200,
      headers: { "content-type": contentType },
      isBase64Encoded: true,
      body: bytes.toString("base64"),
    };
  }

  const app = await getApp();
  const result = await app.handle({
    method: event.requestContext.http.method,
    path: event.rawPath,
    query: event.queryStringParameters ?? {},
    body: event.body ? JSON.parse(event.body) : {},
  });

  return {
    statusCode: result.status,
    headers: {
      "content-type": "application/json",
      ...(result.headers ?? {}),
    },
    cookies: result.cookies,
    body: JSON.stringify(result.body ?? {}),
  };
};

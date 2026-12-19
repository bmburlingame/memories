import type { APIGatewayProxyHandlerV2 } from "aws-lambda";
import { VaultApp } from "./app.js";
import { DynamoCatalog } from "./dynamo-catalog.js";
import { loadPrivateKey } from "./cookies.js";
import { AwsObjectStore } from "./s3.js";

let cached: VaultApp | null = null;
let privateKeyPem = "";

async function getApp(): Promise<VaultApp> {
  if (cached) return cached;
  const table = process.env.TABLE_NAME ?? "photovault";
  const bucket = process.env.ORIGINALS_BUCKET ?? "";
  if (!privateKeyPem && process.env.CLOUDFRONT_PRIVATE_KEY_ARN) {
    privateKeyPem = await loadPrivateKey(process.env.CLOUDFRONT_PRIVATE_KEY_ARN);
  }
  cached = new VaultApp(new DynamoCatalog(table), new AwsObjectStore(bucket), {
    mediaBaseUrl: process.env.CLOUDFRONT_DOMAIN
      ? `https://${process.env.CLOUDFRONT_DOMAIN}`
      : "",
    cookieDomain: process.env.COOKIE_DOMAIN ?? "",
    keyPairId: process.env.CLOUDFRONT_KEY_PAIR_ID ?? "",
    privateKeyPem,
  });
  return cached;
}

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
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

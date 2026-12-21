import { createServer } from "node:http";
import { Readable } from "node:stream";
import { MemoryRows, PeopleStore } from "@photovault/shared";
import { VaultApp } from "./app.js";
import { fetchGooglePhotosMedia } from "./google-photos-media.js";
import { processLocalAsset } from "./local-processing.js";
import { MemoryCatalog } from "./memory-catalog.js";
import { MemoryObjectStore } from "./s3.js";

const catalog = new MemoryCatalog();
const store = new MemoryObjectStore();
const people = new PeopleStore(new MemoryRows());
const port = Number(process.env.PORT ?? 8787);
store.publicBase = `http://localhost:${port}`;
const app = new VaultApp(catalog, store, {
  mediaBaseUrl: `http://localhost:${port}`,
  cookieDomain: "",
  keyPairId: "",
  privateKeyPem: "",
}, people);

function corsOrigin(origin: string | undefined): string {
  if (origin && /^http:\/\/localhost:\d+$/.test(origin)) return origin;
  return "http://localhost:5173";
}

function sendFile(res: import("node:http").ServerResponse, key: string) {
  const file = store.getFile(key);
  if (!file) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  res.statusCode = 200;
  res.setHeader("content-type", file.contentType);
  res.setHeader("cache-control", "no-store");
  res.end(file.body);
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const origin = corsOrigin(typeof req.headers.origin === "string" ? req.headers.origin : undefined);
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("access-control-allow-headers", "authorization,content-type,x-google-access-token");
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,OPTIONS");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const localUpload = url.pathname.match(/^\/local-upload\/([^/]+)\/(\d+)$/);
  if (req.method === "PUT" && localUpload) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const etag = await store.putPartBytes(decodeURIComponent(localUpload[1]), Number(localUpload[2]), Buffer.concat(chunks));
    res.statusCode = 200;
    res.setHeader("etag", etag);
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/local-media/")) {
    const key = decodeURIComponent(url.pathname.replace(/^\/local-media\/(original|derived)\//, ""));
    sendFile(res, key);
    return;
  }
  if (req.method === "GET" && (url.pathname.startsWith("/derived/") || url.pathname.startsWith("/originals/"))) {
    sendFile(res, decodeURIComponent(url.pathname.slice(1)));
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");

  if (req.method === "POST" && url.pathname.endsWith("/google-photos/media")) {
    const body = raw ? JSON.parse(raw) as { url?: string } : {};
    const token = String(req.headers["x-google-access-token"] ?? "");
    const upstream = await fetchGooglePhotosMedia(String(body.url ?? ""), token);
    res.statusCode = upstream.status;
    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    res.setHeader("content-type", contentType);
    if (!upstream.ok || contentType.includes("application/json")) {
      res.end(Buffer.from(await upstream.arrayBuffer()));
      return;
    }
    if (!upstream.body) {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream).pipe(res);
    return;
  }

  const result = await app.handle({
    method: req.method ?? "GET",
    path: url.pathname,
    query: Object.fromEntries(url.searchParams.entries()),
    body: raw ? JSON.parse(raw) : {},
  });

  const complete = url.pathname.match(/\/uploads\/([^/]+)\/complete$/);
  if (complete && result.status === 200) {
    const assetId = (result.body as { asset?: { id?: string } })?.asset?.id;
    if (assetId) {
      try {
        const processed = await processLocalAsset(catalog, store, assetId, people);
        if (processed) {
          (result.body as { asset: unknown }).asset = await app.toSignedView(processed);
        }
      } catch (error) {
        console.error("Local processing failed", error);
      }
    }
  }

  res.statusCode = result.status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(result.body ?? {}));
}).listen(port, () => {
  console.log(`Photo Vault local API on http://localhost:${port}`);
});

export { catalog, store, app };

import { createServer } from "node:http";
import { VaultApp } from "./app.js";
import { MemoryCatalog } from "./memory-catalog.js";
import { MemoryObjectStore } from "./s3.js";

const catalog = new MemoryCatalog();
const store = new MemoryObjectStore();
const app = new VaultApp(catalog, store, {
  mediaBaseUrl: "",
  cookieDomain: "",
  keyPairId: "",
  privateKeyPem: "",
});

const port = Number(process.env.PORT ?? 8787);

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  const result = await app.handle({
    method: req.method ?? "GET",
    path: url.pathname,
    query: Object.fromEntries(url.searchParams.entries()),
    body: raw ? JSON.parse(raw) : {},
  });
  res.statusCode = result.status;
  res.setHeader("content-type", "application/json");
  res.setHeader("access-control-allow-origin", "http://localhost:5173");
  res.setHeader("access-control-allow-headers", "authorization,content-type");
  res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  res.end(JSON.stringify(result.body ?? {}));
}).listen(port, () => {
  console.log(`Photo Vault local API on http://localhost:${port}`);
});

export { catalog, store, app };

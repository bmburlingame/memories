import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "../../dist-lambda");
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [resolve(root, "src/handler.ts")],
  outfile: resolve(outDir, "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});

execSync(`cd "${outDir}" && zip -q api.zip index.mjs`, { stdio: "inherit" });
console.log("Wrote dist-lambda/api.zip");

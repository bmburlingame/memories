import { spawn } from "node:child_process";

const api = spawn("npm", ["run", "dev", "-w", "apps/api"], { stdio: "inherit" });
const web = spawn("npm", ["run", "dev", "-w", "apps/web"], { stdio: "inherit" });

function shutdown() {
  api.kill("SIGTERM");
  web.kill("SIGTERM");
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

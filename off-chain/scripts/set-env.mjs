// Clears the operator service's connection details (API_URL / API_PORT) in the
// project's shared ../.env. The service writes them itself while it runs
// (src/service/run.ts) and blanks them when it stops; this is for `just clean`
// after a service that was killed.
//
//   node scripts/set-env.mjs --clear
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const envPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");
if (!process.argv.includes("--clear") || !existsSync(envPath)) process.exit(0);

const keys = new Set(["API_URL", "API_PORT"]);
const lines = readFileSync(envPath, "utf-8").split("\n");
const out = lines.map((line) => {
  const key = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)?.[1];
  return key && keys.has(key) ? `${key}=` : line;
});
const text = out.join("\n").replace(/\n+$/, "");
writeFileSync(envPath, text.length > 0 ? `${text}\n` : "");

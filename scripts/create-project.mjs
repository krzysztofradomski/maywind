// Creates a project in D1 and its public key in KV, then prints both.
//   npm run create-project -- "My Game"            (local, for wrangler dev)
//   npm run create-project -- "My Game" --remote   (your Cloudflare account)
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export function wrangler(...args) {
  return execFileSync("npx", ["wrangler", ...args, "-c", "wrangler.ingest.jsonc"], { encoding: "utf8", env: { ...process.env, CI: "1" } });
}

export function createProject(name, { remote = false, id = "p_" + randomBytes(6).toString("hex"), key = "pk_" + randomBytes(18).toString("base64url") } = {}) {
  const where = remote ? "--remote" : "--local";
  const sql = `INSERT INTO projects (id, name, created_at, public_key) VALUES ('${id}', '${name.replaceAll("'", "''")}', ${Date.now()}, '${key}')`;
  wrangler("d1", "execute", "maywind", where, "--command", sql);
  wrangler("kv", "key", "put", key, id, "--binding", "KEYS", where);
  return { id, key };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const name = args.find((a) => !a.startsWith("--"));
  if (!name) { console.error('usage: npm run create-project -- "Game name" [--remote]'); process.exit(1); }
  const { id, key } = createProject(name, { remote: args.includes("--remote") });
  console.log(`project_id: ${id}\nkey:        ${key}   (public: ships inside your game)`);
}

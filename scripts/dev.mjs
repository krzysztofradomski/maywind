// Local stack: migrations, a seeded demo project, both Workers and the SDK example page.
//   ingest     http://localhost:8787/v1/e
//   dashboard  http://localhost:8788   (password from .dev.vars, default "dev")
//   example    http://localhost:8789
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { createProject, wrangler } from "./create-project.mjs";

if (!existsSync(".dev.vars")) writeFileSync(".dev.vars", "ADMIN_TOKEN=dev\n");
wrangler("d1", "migrations", "apply", "maywind", "--local");

const seeded = wrangler("d1", "execute", "maywind", "--local", "--json", "--command", "SELECT id FROM projects WHERE id = 'demo'");
if (!JSON.parse(seeded)[0].results.length) {
  createProject("Demo Game", { id: "demo", key: "pk_demo_local" });
  mkdirSync(".wrangler", { recursive: true });
  writeFileSync(".wrangler/demo-history.sql", demoHistory());
  wrangler("d1", "execute", "maywind", "--local", "--file", ".wrangler/demo-history.sql");
  console.log("Seeded project 'demo' (key pk_demo_local) with three weeks of sample history.");
}

// Both Workers share the local D1 file. Start them one after the other: two runtimes opening it at once can hit SQLITE_BUSY.
for (const [config, port, inspector] of [["wrangler.ingest.jsonc", 8787, 9229], ["wrangler.dashboard.jsonc", 8788, 9230]]) {
  spawn("npx", ["wrangler", "dev", "-c", config, "--port", port, "--inspector-port", inspector], { stdio: "inherit" })
    .on("exit", (code) => process.exit(code ?? 1)); // one Worker down = stack down
  while (!(await fetch(`http://localhost:${port}/`).then(() => true, () => false))) await new Promise((r) => setTimeout(r, 300));
}

const types = { ".html": "text/html", ".js": "text/javascript" };
createServer((req, res) => {
  const path = normalize(new URL(req.url, "http://x").pathname).replace(/^(\.\.[/\\])+/, "");
  const file = path.startsWith("/sdk/") ? join("sdk/dist", path.slice(5)) : join("example", path === "/" ? "index.html" : path);
  if (!existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[extname(file)] ?? "text/plain" }).end(readFileSync(file));
}).listen(8789, "localhost", () => console.log("\nexample    http://localhost:8789\ndashboard  http://localhost:8788  (any user, password from .dev.vars)\n"));

// Fake players: some return the next day, fewer a week later, most stop at harder levels.
function demoHistory() {
  const rows = [];
  const day = 86400000;
  const start = Date.now() - 21 * day;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let p = 0; p < 300; p++) {
    const install = `demo${String(p).padStart(6, "0")}`;
    const platform = ["web", "web", "ios", "steam"][p % 4];
    const first = Math.floor(rand() * 21);
    let level = 1;
    for (let d = first; d < 21; d++) {
      if (d > first && rand() > (d === first + 1 ? 0.45 : 0.3)) continue;
      const t0 = start + d * day + Math.floor(rand() * day * 0.9);
      const session = `${install}s${d}`;
      let t = t0;
      const ev = (type, name = null, status = null, value = null) => {
        t += Math.floor(rand() * 90000) + 15000;
        const iso = new Date(t).toISOString().slice(0, 10);
        rows.push(`('demo','${install}','${session}','${platform}','1.0.${d > 14 ? 1 : 0}','${type}',${name ? `'${name}'` : "NULL"},${status ? `'${status}'` : "NULL"},${value ?? "NULL"},${t},'${iso}')`);
      };
      ev("session_start");
      for (let k = 0; k < 3 && level <= 8; k++) {
        ev("progress", `level-${level}`, "start");
        if (rand() < 0.9 - level * 0.08) { ev("progress", `level-${level}`, "complete"); level++; }
        else { ev("progress", `level-${level}`, "fail"); break; }
      }
      if (rand() < 0.3) ev("design", "shop:buy", null, [10, 50, 100][Math.floor(rand() * 3)]);
      if (rand() < 0.5) ev("design", "settings:music_off");
      if (rand() < 0.05) ev("error", "TypeError: cannot read properties of undefined");
      ev("session_end", null, null, t - t0);
    }
  }
  const head = "INSERT INTO events (project_id, install_id, session_id, platform, version, type, name, status, value, ts, day) VALUES\n";
  const out = [];
  for (let i = 0; i < rows.length; i += 500) out.push(head + rows.slice(i, i + 500).join(",\n") + ";");
  return out.join("\n");
}

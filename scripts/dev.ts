// Local stack: build (watching), migrations, the Worker, and a demo game.
//   http://localhost:8787            admin (token from .dev.vars, default "dev")
//   http://localhost:8787/v1/e       where games send events
//   http://localhost:8787/example/   a tiny game wired to the SDK
//   http://localhost:8788            the landing page (site/)
// Workers AI only runs on Cloudflare, so by default the Worker runs local only and needs no login (the agent then says
// Workers AI failed). `pnpm run dev -- --ai` connects it: wrangler asks you to sign in, and answers spend your
// account's neurons.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { wrangler } from "./create-project.ts";

const PORT = 8787;
if (!existsSync(".dev.vars")) writeFileSync(".dev.vars", "ADMIN_TOKEN=dev\n");
const token = readFileSync(".dev.vars", "utf8").match(/^ADMIN_TOKEN=(\S+)/m)?.[1] ?? "dev";

const run = (cmd: string, args: (string | number)[]) =>
	spawn(cmd, args.map(String), { stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 1));
run("node", ["scripts/build.ts", "--watch"]);
while (!existsSync("public/assets/main.js")) await new Promise((r) => setTimeout(r, 200));
wrangler("d1", "migrations", "apply", "DB", "--local");
const ai = process.argv.includes("--ai");
run("pnpm", ["exec", "wrangler", "dev", "--port", PORT, ...(ai ? [] : ["--local"])]);
run("pnpm", ["exec", "wrangler", "dev", "-c", "wrangler.site.jsonc", "--port", PORT + 1, "--inspector-port", 9230]);

const api = (path: string, init?: RequestInit) =>
	fetch(`http://localhost:${PORT}/api${path}`, { ...init, headers: { authorization: `Bearer ${token}` } });
while (
	!(await api("/me").then(
		(r) => r.ok,
		() => false,
	))
)
	await new Promise((r) => setTimeout(r, 300));
const { games } = (await (await api("/games")).json()) as { games: { id: string }[] };
if (!games.some((g) => g.id === "demo")) {
	for (let part = 0, done = false; !done; part++)
		({ done } = (await (await api("/demo", { method: "POST", body: JSON.stringify({ part }) })).json()) as {
			done: boolean;
		});
	console.log("\nLoaded the demo game “Paper Kites” (key pk_demo).");
}
console.log(
	`\nadmin    http://localhost:${PORT}   (token: ${token})\nexample  http://localhost:${PORT}/example/\nlanding  http://localhost:${PORT + 1}\n`,
);

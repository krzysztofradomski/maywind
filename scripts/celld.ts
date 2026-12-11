// Maywind on celld (github.com/denoland/celld), which runs this Worker on your own machines. See doc/celld.md.
//   node scripts/celld.ts deploy        ADMIN_TOKEN and CELLD_BUCKET (and, for the bucket export, EXPORT_S3_KEY_ID and
//                                       EXPORT_S3_SECRET; for the agent, AI_BASE_URL, AI_API_KEY and AI_MODEL) from
//                                       the environment: writes wrangler.celld.json,
//                                       deploys it, then applies migrations/ through a running node
//   node scripts/celld.ts dev [args]    runs it locally on `celld dev` with migrations/ applied; the token comes
//                                       from .dev.vars; args go to celld dev (--port N, --clean, --no-watch...)
// Both need `celld` on PATH, and celld needs esbuild on PATH (pnpm run puts this project's on it).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { experimental_readRawConfig, type Unstable_RawConfig } from "wrangler";

// Keys celld refuses. The rate limits fall back to src/limit.ts and the token goes in vars; the hosted env and
// observability are Cloudflare's; celld has no Workers AI, so the agent runs on AI_BASE_URL's provider there, or not at all. Any
// other key celld doesn't know stops its deploy loudly, so this is no allowlist.
const UNSUPPORTED = ["ratelimits", "secrets", "env", "observability", "routes", "workers_dev", "preview_urls", "ai"];

export function celldConfig(
	raw: Unstable_RawConfig,
	{ main, vars = {} }: { main?: string; vars?: Record<string, string> } = {},
): Record<string, unknown> {
	const out: Record<string, unknown> = Object.fromEntries(
		Object.entries(raw).filter(([key]) => !UNSUPPORTED.includes(key)),
	);
	if (main) out.main = main;
	out.vars = { ...raw.vars, ...vars };
	return out;
}

const CONFIG = "wrangler.celld.json"; // holds the admin token: gitignored
const DEV_CONFIG = "wrangler.celld-dev.json";

const celld = (...args: string[]) => execFileSync("celld", args, { stdio: "inherit" });
const write = (path: string, config: Record<string, unknown>) =>
	writeFileSync(path, `${JSON.stringify(config, null, "\t")}\n`, { mode: 0o600 });

if (import.meta.main) {
	const raw = experimental_readRawConfig({ config: "wrangler.jsonc" }).rawConfig;
	const [mode, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
	if (mode === "deploy") {
		const token = process.env.ADMIN_TOKEN;
		if (!token) {
			console.error("Set ADMIN_TOKEN to the admin password: celld has no secret store, so it goes in vars.");
			process.exit(1);
		}
		const db = raw.d1_databases?.[0]?.database_name ?? "maywind";
		// celld has no secret store: the bucket export's S3 key (src/jobs/export.ts) goes in vars too, when it is set. So
		// does the agent's provider (celld has no Workers AI): its address, key and model.
		const fromEnv = Object.fromEntries(
			["EXPORT_S3_KEY_ID", "EXPORT_S3_SECRET", "AI_BASE_URL", "AI_API_KEY", "AI_MODEL"].flatMap((name) => {
				const value = process.env[name];
				return value ? [[name, value]] : [];
			}),
		);
		write(CONFIG, celldConfig(raw, { vars: { ADMIN_TOKEN: token, ...fromEnv } }));
		// ponytail: code first, then schema, because `celld d1` needs a node serving a deployment (on a first deploy
		// there is none before this one). Between the two, new code can meet the old schema for a moment.
		celld("deploy", CONFIG);
		celld("d1", "migrations", "apply", db, CONFIG);
	} else if (mode === "dev") {
		if (!existsSync(".dev.vars")) writeFileSync(".dev.vars", "ADMIN_TOKEN=dev\n");
		const token = readFileSync(".dev.vars", "utf8").match(/^ADMIN_TOKEN=(\S+)/m)?.[1] ?? "dev";
		const at = rest.indexOf("--port");
		const port = at === -1 ? "9876" : rest[at + 1];
		write(DEV_CONFIG, celldConfig(raw, { main: "scripts/celld-dev.ts" }));
		const server = spawn("celld", ["dev", DEV_CONFIG, ...(at === -1 ? ["--port", port] : []), ...rest], {
			stdio: "inherit",
		});
		server.on("exit", (code) => process.exit(code ?? 1));
		const base = `http://127.0.0.1:${port}`;
		while (
			!(await fetch(`${base}/api/me`).then(
				() => true,
				() => false,
			))
		)
			await new Promise((r) => setTimeout(r, 300));
		const migrations = readdirSync("migrations")
			.filter((f) => f.endsWith(".sql"))
			.sort()
			.map((name) => ({ name, sql: readFileSync(`migrations/${name}`, "utf8") }));
		const res = await fetch(`${base}/__migrate`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
			body: JSON.stringify(migrations),
		});
		if (!res.ok) {
			console.error(`Applying migrations/ failed: ${res.status} ${await res.text()}`);
			server.kill();
			process.exit(1);
		}
		const { applied } = (await res.json()) as { applied: string[] };
		console.log(`\nmigrations applied: ${applied.join(", ") || "none new"}\nadmin  ${base}   (token from .dev.vars)\n`);
	} else {
		console.error("usage: node scripts/celld.ts deploy | dev [celld dev options]");
		process.exit(1);
	}
}

// The entry `celld dev` runs (through `pnpm run dev:celld`): maywind's Worker, plus POST /__migrate, through which
// scripts/celld.ts applies migrations/. celld's own `d1 migrations` command needs a fleet bucket, and celld dev has
// none. Deploys use src/index.ts: this file is never deployed.
import { authenticate } from "../src/auth.ts";
import worker from "../src/index.ts";

type Migration = { name: string; sql: string };

// One migration file's statements: comments dropped, split on ";".
// ponytail: breaks on a ";" or "--" inside a string or a trigger body; migrations/ has neither.
export const statements = (sql: string) =>
	sql
		.replace(/--.*$/gm, "")
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean);

export default {
	async fetch(req, env): Promise<Response> {
		if (new URL(req.url).pathname !== "/__migrate") return worker.fetch(req, env);
		if (req.method !== "POST" || (await authenticate(req, env))?.kind !== "admin_token")
			return new Response(null, { status: 404 });
		// The table and columns wrangler and `celld d1 migrations` keep, so either can take over later.
		await env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
		).run();
		const done = new Set(
			(await env.DB.prepare("SELECT name FROM d1_migrations").all<{ name: string }>()).results.map((r) => r.name),
		);
		const applied: string[] = [];
		for (const m of await req.json<Migration[]>()) {
			if (done.has(m.name)) continue;
			// One transaction per file, as wrangler applies them.
			await env.DB.batch([
				...statements(m.sql).map((s) => env.DB.prepare(s)),
				env.DB.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(m.name),
			]);
			applied.push(m.name);
		}
		return Response.json({ applied });
	},
} satisfies ExportedHandler<Env>;

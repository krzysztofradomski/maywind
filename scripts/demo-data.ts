// Makes the public demo's canned data (the files admin/src/demo.ts serves).
//   node scripts/demo-data.ts [out-folder]
//
// No Cloudflare database is involved. The demo game is generated into an in-memory SQLite database (Node's own),
// the Worker's real API then answers every request the demo's screens make, and the answers are saved as JSON.
// So the demo shows exactly what the admin would show for that game, without the deployed demo ever running a query.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { DEMO_PERIODS, type DemoIndex, demoKey, type ReelEvent } from "../admin/src/demo.ts";
import { addDays, type Filters, query } from "../admin/src/lib.ts";
import { DEMO_RETENTION, OVERVIEW, PRESETS } from "../admin/src/presets.ts";
import { TS_SDK_VERSION } from "../sdk/wire.ts";
import { METRIC, SEGMENTS } from "../src/catalogue.ts";
import { DEMO_ERRORS, DEMO_ID, DEMO_PARTS, seedDemo, simulateLive } from "../src/demo.ts";
import { fingerprint } from "../src/fingerprint.ts";
import worker from "../src/index.ts";

// The part of Cloudflare's D1 interface the Worker uses, on top of Node's SQLite.
function database(db: DatabaseSync) {
	const statement = (sql: string, values: SQLInputValue[] = []) => ({
		bind: (...v: unknown[]) =>
			statement(sql, v.map((x) => (typeof x === "boolean" ? Number(x) : x)) as SQLInputValue[]),
		all: async () => ({ results: db.prepare(sql).all(...values), success: true, meta: {} }),
		first: async () => db.prepare(sql).get(...values) ?? null,
		// The Worker reads how many rows a write changed, to tell a fresh insert from one that lost a race.
		run: async () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
	});
	return {
		prepare: (sql: string) => statement(sql),
		batch: async (statements: ReturnType<typeof statement>[]) => {
			db.exec("BEGIN");
			try {
				const out = [];
				for (const s of statements) out.push(await s.all());
				db.exec("COMMIT");
				return out;
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
	};
}

// How many of the players seen last the demo's Players page lists, each with its sessions.
const DEMO_PLAYERS = 12;
type ErrorAnswer = DemoIndex["error_details"][string];
// An error's stacks link to who hit it, whom the demo may not hold: it shows them without the link.
const unlinked = (d: ErrorAnswer): ErrorAnswer => ({ ...d, stacks: d.stacks.map(({ install: _, ...s }) => s) });

// The demo game's saved segments: the segment picker, comparing segments and the Segments page show these.
const DEMO_SEGMENTS = [
	{ id: "payers", name: "Payers", def: { match: "all", rules: [{ kind: "spent", op: ">=", amount: 0.01 }] } },
	{
		id: "beat_level_6",
		name: "Beat level 6",
		def: { match: "all", rules: [{ kind: "did", event: { type: "progress", name: "level-06", status: "complete" } }] },
	},
];

// The demo game's saved funnels: the Funnels page shows these, as a whole and by each breakdown.
const DEMO_FUNNELS = [
	{
		id: "tutorial_to_purchase",
		name: "Tutorial to first purchase",
		def: {
			steps: [{ type: "design", name: "tutorial:*" }, { type: "design", name: "shop:open" }, { type: "business" }],
			window_hours: 168,
		},
	},
];

// Which errors have been looked at: the generator's errors already carry their stacks and fingerprints, so only the
// resolutions (made by a person in the real app) are added.
async function resolveDemoErrors(sqlite: DatabaseSync) {
	const resolve = sqlite.prepare(
		"INSERT INTO error_groups (project_id, fp, status, resolved_at, resolved_versions, note) VALUES (?, ?, 'resolved', ?, ?, ?)",
	);
	for (const e of DEMO_ERRORS)
		if (e.resolved)
			resolve.run(
				DEMO_ID,
				await fingerprint(e.message, e.detail),
				Date.now() - e.resolved.daysAgo * 86400000,
				JSON.stringify(e.resolved.versions),
				e.resolved.note,
			);
}

export async function buildDemoData(out: string) {
	const sqlite = new DatabaseSync(":memory:");
	for (const f of readdirSync("migrations").sort()) sqlite.exec(readFileSync(`migrations/${f}`, "utf8"));
	const kv = new Map<string, string>();
	const unlimited = { limit: async () => ({ success: true }) };
	// Stand-ins for the Worker's bindings: only what generating and reading the demo game touches.
	const env = {
		DB: database(sqlite),
		KEYS: {
			get: async (k: string) => kv.get(k) ?? null,
			put: async (k: string, v: string) => void kv.set(k, v),
			delete: async (k: string) => void kv.delete(k),
		},
		LIMITER: unlimited,
		LOGIN_LIMITER: unlimited,
		LOGIN_ACCOUNT_LIMITER: unlimited,
		ADMIN_TOKEN: "build",
		INGEST_URL: "",
		DEMO_READ_ONLY: "",
		DEMO_HOST: "",
	} as unknown as Env;

	for (let part = 0; part < DEMO_PARTS; part++) await seedDemo(env, part);
	await resolveDemoErrors(sqlite);

	const ask = async (path: string, init: { method: string; body: unknown } = { method: "GET", body: undefined }) => {
		const res = await worker.fetch(
			new Request(`http://build/api${path}`, {
				method: init.method,
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
				headers: { authorization: "Bearer build" },
			}) as Request<unknown, IncomingRequestCfProperties>,
			env,
		);
		if (!res.ok) throw new Error(`demo data: ${path} answered ${res.status}: ${await res.text()}`);
		return res.json();
	};

	const today = new Date().toISOString().slice(0, 10);
	// Every chart on the Overview and the built-in dashboards, once each.
	const widgets = [
		...new Map(
			[...OVERVIEW, ...PRESETS.flatMap((p) => p.layout)].map((w) => [`${w.metric}|${w.dim ?? ""}|${w.event ?? ""}`, w]),
		).values(),
	];
	const game = `/games/${DEMO_ID}`;
	for (const { id, name, def } of DEMO_SEGMENTS)
		await ask(`${game}/segments/${id}`, { method: "PUT", body: { name, def } });
	for (const { id, name, def } of DEMO_FUNNELS)
		await ask(`${game}/funnels/${id}`, { method: "PUT", body: { name, def } });
	// The platforms the demo game has players on: its filter bar offers these and nothing else.
	const { platforms } = ((await ask(game)) as { meta: { platforms: string[] } }).meta;
	rmSync(out, { recursive: true, force: true }); // files for platforms the demo no longer has go too
	mkdirSync(out, { recursive: true });
	let bytes = 0;
	const save = (name: string, data: unknown) => {
		const text = JSON.stringify(data);
		bytes += text.length;
		writeFileSync(`${out}/${name}.json`, text);
	};

	// One file per period for each platform (all of them first), and one for each saved segment on every platform.
	const views = [
		...["", ...platforms].map((platform) => ({ platform, segment: "" })),
		...DEMO_SEGMENTS.map(({ id }) => ({ platform: "", segment: id })),
	];
	for (const days of DEMO_PERIODS) {
		for (const { platform, segment } of views) {
			const answers: Record<string, unknown> = {};
			const keep = async (path: string) => {
				const at = demoKey(path, today);
				if (!at) throw new Error(`demo data: no place for ${path}`);
				answers[at.key] = await ask(path);
			};
			const now: Filters = {
				days,
				from: addDays(today, -(days - 1)),
				to: today,
				platform,
				runtime: "",
				version: "",
				country: "",
				source: "",
				compare: false,
				segment,
				segments: null,
			};
			// The period before, which a chart asks for when "compare" is on.
			const before: Filters = { ...now, from: addDays(today, -(2 * days - 1)), to: addDays(today, -days) };
			await keep(`${game}/summary?${query(now)}`);
			for (const w of widgets) {
				const extra = { dim: w.dim ?? undefined, event: w.event ?? undefined };
				await keep(`${game}/metrics/${w.metric}?${query(now, extra)}`);
				if (METRIC[w.metric]?.kind === "series" && !w.dim)
					await keep(`${game}/metrics/${w.metric}?${query(before, extra)}`);
			}
			// The Funnels page: each funnel as a whole and by each breakdown it offers.
			for (const { id } of DEMO_FUNNELS)
				for (const dim of [undefined, ...SEGMENTS])
					await keep(`${game}/metrics/custom_funnel?${query(now, { funnel: id, dim })}`);
			// Retention from an event, for the pairs the Add a chart drawer can show.
			for (const { start, back } of DEMO_RETENTION)
				await keep(
					`${game}/metrics/event_retention?${query(now, { start: JSON.stringify(start), back: JSON.stringify(back) })}`,
				);
			save(segment ? `${days}-segment-${segment}` : `${days}-${platform || "all"}`, answers);
		}
	}

	// What the Setup page's Health card shows: a week of accepted batches from the SDK, and one kind of refusal.
	const insertHealth = sqlite.prepare(
		"INSERT INTO ingest_health (project_id, day, reason, n, sample) VALUES (?, ?, ?, ?, ?)",
	);
	for (let back = 0; back < 7; back++) {
		const day = addDays(today, -back);
		insertHealth.run(DEMO_ID, day, "ok", 400 - back * 23, null);
		insertHealth.run(DEMO_ID, day, `sdk:ts/${TS_SDK_VERSION}`, 400 - back * 23, null);
	}
	insertHealth.run(
		DEMO_ID,
		addDays(today, -2),
		"bad name",
		3,
		JSON.stringify({ type: "design", name: "shop open", ts: Date.now() - 2 * 86400000 }),
	);

	// The Errors page: the groups of the last 90 days (the longest period the filter bar offers) and each one's detail.
	// Its status and version filters are applied to this list by the mock adapter, whatever period is picked.
	const errorPeriod = `from=${addDays(today, -89)}&to=${today}`;
	const errors = (await ask(`${game}/errors?${errorPeriod}`)) as DemoIndex["errors"];

	// The Players page: the players seen last, and each one's sessions in a file of their own.
	const recent = ((await ask(`${game}/recent-installs`)) as DemoIndex["players"]).players.slice(0, DEMO_PLAYERS);
	save(
		"players",
		Object.fromEntries(
			await Promise.all(recent.map(async (p) => [p.install, await ask(`${game}/installs/${p.install}`)] as const)),
		),
	);

	// A minute and a half of made-up players for the Live page, recorded once and replayed on a loop.
	const index: Omit<DemoIndex, "reel" | "reelMs"> = {
		generated: today,
		games: await ask("/games"),
		portfolio: { 7: await ask(`${game}/portfolio?days=7`), 30: await ask(`${game}/portfolio?days=30`) },
		game: (await ask(game)) as { id: string },
		health: await ask(`${game}/health`),
		segments: (await ask(`${game}/segments`)) as DemoIndex["segments"],
		funnels: (await ask(`${game}/funnels`)) as DemoIndex["funnels"],
		errors,
		players: { players: recent },
		// What the Config and A/B tests pages ask: the demo's test and the verdict the server gives it.
		config: await ask(`${game}/config`),
		experiments: await ask(`${game}/experiments`),
		error_details: Object.fromEntries(
			await Promise.all(
				errors.groups.map(
					async (g) => [g.id, unlinked((await ask(`${game}/errors/${g.id}?${errorPeriod}`)) as ErrorAnswer)] as const,
				),
			),
		),
		segment_counts: Object.fromEntries(
			await Promise.all(
				DEMO_SEGMENTS.map(async ({ id }) => [id, await ask(`${game}/segment-count?segment=${id}`)] as const),
			),
		),
	};
	const start = Date.now();
	await simulateLive(env, start);
	const reel = sqlite
		.prepare(
			"SELECT ts - ?1 AS dt, type, name, status, value, platform, country, version, substr(session_id, -6) AS session FROM events WHERE project_id = ?2 AND ts > ?1 AND type != 'perf' ORDER BY ts",
		)
		.all(start, DEMO_ID) as unknown as ReelEvent[];
	save("index", { ...index, reelMs: 90000, reel } satisfies DemoIndex);
	return { files: DEMO_PERIODS.length * views.length + 2, bytes };
}

if (import.meta.main) {
	const started = Date.now();
	const { files, bytes } = await buildDemoData(process.argv[2] ?? "admin/public/demo-data");
	console.log(
		`demo data: ${files} files, ${Math.round(bytes / 1024)} KB, in ${((Date.now() - started) / 1000).toFixed(1)} s`,
	);
}

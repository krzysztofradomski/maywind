// Remote config and A/B experiments. D1 keeps every published version; KV holds the live copy games download.

import { MAX_EXPERIMENTS, NAME } from "../sdk/wire.ts";
import { liveConfigKey } from "./db.ts";
import { defaultPlan, type Plan, PRIMARIES } from "./explain.ts";
import { HttpError } from "./http.ts";
import type { Values, Variant } from "./resolve.ts";
import { type Audience, type ConfigRule, checkAudience, checkRules, type LiveDoc, MAX_RULES } from "./targeting.ts";
import { asText } from "./validate.ts";

export type { Values, Variant };
export type Experiment = {
	id: string;
	name: string;
	status: "draft" | "running" | "stopped";
	variants: Variant[];
	audience: Audience | null;
	traffic: number;
	goal: string | null;
	/** What the test is judged on; null until one is saved, and then it is judged by defaultPlan(goal). */
	plan: Plan | null;
	created_at: number;
	started_at: number | null;
	stopped_at: number | null;
};

const MAX_CONFIG_BYTES = 32 * 1024;

export class ConfigError extends Error {}

export function checkValues(values: unknown): Values {
	if (!values || typeof values !== "object" || Array.isArray(values))
		throw new ConfigError("Config must be an object of key/value pairs.");
	for (const k of Object.keys(values)) {
		if (!NAME.test(k))
			throw new ConfigError(`Bad config key "${k}". Keys use letters, digits and _ . : / - (up to 64 characters).`);
	}
	if (JSON.stringify(values).length > MAX_CONFIG_BYTES) throw new ConfigError("Config is larger than 32 KB.");
	return values as Values;
}

// The current version's rules sit beside its values; a version published before rules existed has none (NULL).
export async function getConfig(db: D1Database, projectId: string) {
	const { results } = await db
		.prepare(
			"SELECT version, json, rules, note, published_at FROM configs WHERE project_id = ? ORDER BY version DESC LIMIT 20",
		)
		.bind(projectId)
		.all<{ version: number; json: string; rules: string | null; note: string | null; published_at: number }>();
	const history = results.map((r) => ({
		version: r.version,
		note: r.note,
		published_at: r.published_at,
		values: JSON.parse(r.json) as Values,
	}));
	const rules = results[0]?.rules ? (JSON.parse(results[0].rules) as ConfigRule[]) : [];
	return { version: history[0]?.version ?? 0, values: history[0]?.values ?? {}, rules, history };
}

/** What the team changed in the live game, by UTC day, newest first: config versions published, experiments started and
 *  stopped. The charts mark these days (admin/src/lib.ts chartFlags). */
export async function gameChanges(db: D1Database, projectId: string) {
	const { results } = await db
		.prepare(
			`SELECT date(ts / 1000, 'unixepoch') AS day, label, note FROM (
				SELECT published_at AS ts, 'config ' || version AS label,
					'Config version ' || version || COALESCE(': ' || NULLIF(note, ''), '') AS note
				FROM configs WHERE project_id = ?1
				UNION ALL SELECT started_at, 'test started', 'Experiment started: ' || name
				FROM experiments WHERE project_id = ?1 AND started_at IS NOT NULL
				UNION ALL SELECT stopped_at, 'test stopped', 'Experiment stopped: ' || name
				FROM experiments WHERE project_id = ?1 AND stopped_at IS NOT NULL
			) ORDER BY ts DESC LIMIT 100`,
		)
		.bind(projectId)
		.all<{ day: string; label: string; note: string }>();
	return results;
}

export async function listExperiments(db: D1Database, projectId: string): Promise<Experiment[]> {
	const { results } = await db
		.prepare(
			"SELECT id, name, status, variants, audience, traffic, goal, plan, created_at, started_at, stopped_at FROM experiments WHERE project_id = ? ORDER BY created_at DESC",
		)
		.bind(projectId)
		.all<
			Omit<Experiment, "variants" | "audience" | "plan"> & {
				variants: string;
				audience: string | null;
				plan: string | null;
			}
		>();
	return results.map((r) => ({
		...r,
		variants: JSON.parse(r.variants) as Variant[],
		audience: r.audience ? (JSON.parse(r.audience) as Audience) : null,
		plan: r.plan ? (JSON.parse(r.plan) as Plan) : null,
	}));
}

// What GET /v1/c resolves for each install (src/targeting.ts): current values and rules plus the running experiments
// with their audience and traffic. The SDK picks variants itself. KV takes one write a second per key, so each change
// writes it once, after everything it changes is in D1.
async function publishLive(db: D1Database, kv: KVNamespace, projectId: string) {
	const [config, experiments] = await Promise.all([getConfig(db, projectId), listExperiments(db, projectId)]);
	const live: LiveDoc = {
		v: config.version,
		values: config.values,
		rules: config.rules,
		experiments: experiments
			.filter((e) => e.status === "running")
			.map((e) => ({ id: e.id, variants: e.variants, audience: e.audience, traffic: e.traffic })),
	};
	await kv.put(liveConfigKey(projectId), JSON.stringify(live));
	return live;
}

/** Writes the live config again when the copy in KV is behind D1: an older config version, or not the experiments
 *  D1 says are running (a KV write that failed after D1 changed). `experiments` is the game's list, already read.
 *  Returns whether it wrote. */
export async function healLive(
	db: D1Database,
	kv: KVNamespace,
	projectId: string,
	experiments: Experiment[],
): Promise<boolean> {
	const live = await kv.get<Partial<LiveDoc>>(liveConfigKey(projectId), "json");
	const latest = await db
		.prepare("SELECT MAX(version) AS v FROM configs WHERE project_id = ?")
		.bind(projectId)
		.first<{ v: number | null }>();
	const ids = (list: { id: string }[]) =>
		list
			.map((e) => e.id)
			.sort()
			.join("\n");
	const running = ids(experiments.filter((e) => e.status === "running"));
	if ((live?.v ?? 0) >= (latest?.v ?? 0) && ids(live?.experiments ?? []) === running) return false;
	await publishLive(db, kv, projectId);
	return true;
}

function checkVersion(current: number, expected: number) {
	if (expected !== current)
		throw new ConfigError(
			`Config is at version ${current}, not ${expected}. Read it again, re-apply your change and publish with expected_version ${current}.`,
		);
}

// expectedVersion guards against two people (or agents) overwriting each other. Rules left out (undefined) are kept
// as the current version has them, so a change of values alone never drops them.
export async function publishConfig(
	db: D1Database,
	kv: KVNamespace,
	projectId: string,
	values: unknown,
	note: string | null,
	expectedVersion?: number,
	rules?: unknown,
) {
	const clean = checkValues(values);
	const cleanRules = rules === undefined ? undefined : checkRules(rules);
	const current = await getConfig(db, projectId);
	if (expectedVersion !== undefined) checkVersion(current.version, expectedVersion);
	const res = await db
		.prepare(
			"INSERT INTO configs (project_id, version, json, rules, note, published_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
		)
		.bind(
			projectId,
			current.version + 1,
			JSON.stringify(clean),
			JSON.stringify(cleanRules ?? current.rules),
			note?.slice(0, 200) ?? null,
			Date.now(),
		)
		.run();
	if (res.meta.changes !== 1)
		throw new ConfigError("Someone else published at the same moment. Read the config again and retry.");
	await publishLive(db, kv, projectId);
	return getConfig(db, projectId);
}

function checkVariants(variants: unknown): Variant[] {
	if (!Array.isArray(variants) || variants.length < 2 || variants.length > 6)
		throw new ConfigError("An experiment needs 2 to 6 variants.");
	const seen = new Set<string>();
	return variants.map((v) => {
		const { name, weight, values } = (v ?? {}) as Partial<Variant>;
		if (typeof name !== "string" || !NAME.test(name))
			throw new ConfigError("Variant names use letters, digits and _ . : / - (e.g. control, bigger_reward).");
		if (seen.has(name)) throw new ConfigError(`Two variants are both named "${name}".`);
		seen.add(name);
		if (typeof weight !== "number" || !(weight > 0) || weight > 1000)
			throw new ConfigError(`Variant "${name}" needs a weight above 0.`);
		return { name, weight, values: checkValues(values ?? {}) };
	});
}

function checkTraffic(traffic: unknown): number {
	if (traffic === 0)
		throw new ConfigError("Traffic 0 reaches nobody. Stop the experiment instead, or give it 1 to 100 percent.");
	if (typeof traffic !== "number" || !Number.isInteger(traffic) || traffic < 1 || traffic > 100)
		throw new ConfigError("Traffic is a whole number from 1 to 100 (the percentage of players in the test).");
	return traffic;
}

const AUTOS = ["off", "stop", "rollout"] as const;
const among = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

function checkPlan(plan: unknown, goal: string | null): Plan {
	const { primary, mde, auto } = (plan !== null && typeof plan === "object" ? plan : {}) as Record<string, unknown>;
	if (!among(PRIMARIES, primary)) throw new ConfigError(`A plan's primary metric is one of ${PRIMARIES.join(", ")}.`);
	if (primary === "goal" && !goal)
		throw new ConfigError("A plan judged on the goal needs the experiment's goal event.");
	if (typeof mde !== "number" || !(mde > 0) || mde > 1)
		throw new ConfigError("A plan's mde is the smallest change worth finding: above 0 and at most 1 (0.1 is 10%).");
	if (!among(AUTOS, auto)) throw new ConfigError("A plan's auto is off, stop or rollout.");
	return { primary, mde, auto };
}

export async function saveExperiment(
	db: D1Database,
	kv: KVNamespace,
	projectId: string,
	input: Record<string, unknown>,
) {
	const id = asText(input.id);
	if (!NAME.test(id))
		throw new ConfigError("Experiment id uses letters, digits and _ . : / - (e.g. level6_difficulty).");
	const status = asText(input.status ?? "draft");
	if (!["draft", "running", "stopped"].includes(status))
		throw new ConfigError("Status must be draft, running or stopped.");
	const name = (asText(input.name) || id).slice(0, 80);
	const goal = input.goal ? asText(input.goal) : null;
	if (goal !== null && !NAME.test(goal.replace(/\*$/, ""))) throw new ConfigError("Goal must be a custom event name.");
	const variants = checkVariants(input.variants);
	// Who is in a test is fixed when it starts: moving the audience or the share mid-test mixes installs that saw
	// different things into one result. Left out, they keep what is saved (a new experiment: everyone, 100%).
	const saved = (await listExperiments(db, projectId)).find((e) => e.id === id);
	const audience =
		input.audience === undefined ? (saved?.audience ?? null) : checkAudience(input.audience, "Experiment audience");
	const traffic = input.traffic === undefined ? (saved?.traffic ?? 100) : checkTraffic(input.traffic);
	if (
		saved &&
		saved.status !== "draft" &&
		(JSON.stringify(audience) !== JSON.stringify(saved.audience) || traffic !== saved.traffic)
	)
		throw new ConfigError(
			"The audience and traffic of an experiment can change only while it is a draft. Stop it and save a new experiment to test another audience.",
		);
	// So are its goal and its groups: a new weight moves installs between variants, and a new goal re-judges the test.
	const groups = (list: Variant[]) => JSON.stringify(list.map((v) => [v.name, v.weight]));
	if (saved && saved.status !== "draft" && (goal !== saved.goal || groups(variants) !== groups(saved.variants)))
		throw new ConfigError(
			"An experiment's goal and variants (their names, order and weights) can change only while it is a draft. Stop it and save a new experiment to test something else.",
		);
	// Likewise what it is judged on, or a test could be re-judged until it wins; what happens on its own may change.
	// A kept plan is checked again: one judged on the goal still needs it.
	const given = input.plan === undefined ? (saved?.plan ?? null) : input.plan;
	const plan = given === null ? null : checkPlan(given, goal);
	if (saved && saved.status !== "draft") {
		const was = saved.plan ?? defaultPlan(saved.goal);
		const is = plan ?? defaultPlan(goal);
		if (is.primary !== was.primary || is.mde !== was.mde)
			throw new ConfigError(
				"The plan's metric and smallest change can change only while the experiment is a draft; auto may change at any time.",
			);
	}
	if (status === "running") {
		// A game reports every running experiment's variant in one batch, and a batch carries at most MAX_EXPERIMENTS.
		const others = (await listExperiments(db, projectId)).filter((e) => e.status === "running" && e.id !== id).length;
		if (others >= MAX_EXPERIMENTS)
			throw new ConfigError(`A game can run ${MAX_EXPERIMENTS} experiments at once. Stop one before starting another.`);
	}
	const now = Date.now();
	await db
		.prepare(
			`INSERT INTO experiments (project_id, id, name, status, variants, goal, audience, traffic, plan, created_at, started_at, stopped_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?8, ?9, ?10, ?7, CASE WHEN ?4 = 'running' THEN ?7 END, NULL)
     ON CONFLICT (project_id, id) DO UPDATE SET name = ?3, status = ?4, variants = ?5, goal = ?6, audience = ?8, traffic = ?9, plan = ?10,
       started_at = CASE WHEN ?4 = 'running' THEN COALESCE(started_at, ?7) ELSE started_at END,
       stopped_at = CASE WHEN ?4 = 'stopped' THEN COALESCE(stopped_at, ?7) ELSE NULL END`,
		)
		.bind(
			projectId,
			id,
			name,
			status,
			JSON.stringify(variants),
			goal,
			now,
			audience && JSON.stringify(audience),
			traffic,
			plan && JSON.stringify(plan),
		)
		.run();
	await publishLive(db, kv, projectId);
	return listExperiments(db, projectId);
}

type Published = { values: Values; rules: ConfigRule[] };

// The config with `variant` rolled out to `percent` of installs, or null when it already is. At 100% its values join
// the base values (and an earlier partial rollout's rule goes); below, a rule exp:<id> carries them, for the test's audience (everyone when it had none) up to the percentage.
function rolledOut(current: Published, e: Experiment, variant: Variant, percent: number): Published | null {
	const id = `exp:${e.id}`;
	const others = current.rules.filter((r) => r.id !== id);
	if (percent === 100) {
		const values = { ...current.values, ...variant.values };
		const same = JSON.stringify(values) === JSON.stringify(current.values) && others.length === current.rules.length;
		return same ? null : { values, rules: others };
	}
	if (!NAME.test(id))
		throw new ConfigError(
			`A rollout below 100% adds the rule "exp:${e.id}", longer than the 64 characters a rule id has. Roll it out to 100%, or add a rule on the Config page.`,
		);
	const had = current.rules.find((r) => r.id === id);
	if (
		had &&
		JSON.stringify(had.audience) === JSON.stringify(e.audience) &&
		had.rollout === percent &&
		JSON.stringify(had.values) === JSON.stringify(variant.values)
	)
		return null;
	if (!had && current.rules.length >= MAX_RULES)
		throw new ConfigError(
			`The config already has ${MAX_RULES} rules, the most it holds. Remove one on the Config page, or roll out to 100%, which needs no rule.`,
		);
	const rule: ConfigRule = {
		id,
		name: `${e.name}: ${variant.name}`.slice(0, 80),
		audience: e.audience,
		rollout: percent,
		values: variant.values,
	};
	return { values: current.values, rules: had ? current.rules.map((r) => (r === had ? rule : r)) : [...others, rule] };
}

/** Gives a variant's values to `percent` of installs and stops its experiment, then writes the live config once. The
 *  new config version, guarded by expectedVersion, and the stop go in one batch: neither lands without the other. If
 *  the live write fails, D1 already has both: the same call again publishes nothing new and writes the live config, and
 *  the daily review (healLive) does the same. */
export async function rolloutVariant(
	db: D1Database,
	kv: KVNamespace,
	projectId: string,
	experimentId: string,
	variant: unknown,
	percent: unknown,
	expectedVersion: unknown,
): Promise<{ config: number; experiment: Experiment }> {
	const experiment = (await listExperiments(db, projectId)).find((e) => e.id === experimentId);
	if (!experiment)
		throw new HttpError(404, `No experiment "${experimentId}" in this game. GET /games/:game/experiments lists them.`);
	if (experiment.status === "draft")
		throw new ConfigError(`"${experiment.id}" has not run yet. Start it first, or change the config itself.`);
	const chosen = experiment.variants.find((v) => v.name === variant);
	if (!chosen) throw new ConfigError(`Variant must be one of ${experiment.variants.map((v) => v.name).join(", ")}.`);
	if (typeof percent !== "number" || !Number.isInteger(percent) || percent < 1 || percent > 100)
		throw new ConfigError("Percent is a whole number from 1 to 100; at 100 the values join the base values.");
	if (typeof expectedVersion !== "number")
		throw new ConfigError("expected_version is the config version you read, so a rollout never overwrites a change.");
	const current = await getConfig(db, projectId);
	const next = rolledOut(current, experiment, chosen, percent);
	const now = Date.now();
	const stop = db
		.prepare(
			"UPDATE experiments SET status = 'stopped', stopped_at = COALESCE(stopped_at, ?) WHERE project_id = ? AND id = ?",
		)
		.bind(now, projectId, experiment.id);
	let version = current.version;
	if (next) {
		checkVersion(current.version, expectedVersion);
		const values = checkValues(next.values);
		const rules = checkRules(next.rules);
		version = current.version + 1;
		const note = `Rolled out “${chosen.name}” of ${experiment.id} to ${percent}%`;
		// No ON CONFLICT here: a version someone else published at the same moment fails the batch, stop included.
		const insert = db
			.prepare("INSERT INTO configs (project_id, version, json, rules, note, published_at) VALUES (?, ?, ?, ?, ?, ?)")
			.bind(projectId, version, JSON.stringify(values), JSON.stringify(rules), note, now);
		try {
			await db.batch([insert, stop]);
		} catch (error) {
			if (/UNIQUE|constraint/i.test(String(error)))
				throw new ConfigError("Someone else published at the same moment. Read the config again and retry.");
			throw error;
		}
	} else await stop.run();
	const stopped = (await listExperiments(db, projectId)).find((e) => e.id === experiment.id);
	await publishLive(db, kv, projectId);
	return { config: version, experiment: stopped ?? experiment };
}

export async function deleteExperiment(db: D1Database, kv: KVNamespace, projectId: string, id: string) {
	await db.batch([
		db.prepare("DELETE FROM experiments WHERE project_id = ? AND id = ?").bind(projectId, id),
		db.prepare("DELETE FROM assignments WHERE project_id = ? AND experiment = ?").bind(projectId, id),
	]);
	await publishLive(db, kv, projectId);
}

export const liveConfig = (kv: KVNamespace, projectId: string) => kv.get(liveConfigKey(projectId), { cacheTtl: 60 });

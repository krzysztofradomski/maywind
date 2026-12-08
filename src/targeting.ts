// Who gets which config. A rule gives other values to an audience (platform, runtime, version, country or a saved
// segment) or to a percentage of installs; an experiment can be for an audience or a share of traffic. The Worker
// resolves the live document for each GET /v1/c, so rules and audiences never reach a game: it gets the same shape as
// before (v, values, experiments), already worked out for the install that asked. An install that doesn't say who it is
// (an SDK from before rules) gets the base values and only the experiments that are for everyone.

import { fnv1a, isPlatform, isRuntime, NAME, PLATFORMS, RUNTIMES } from "../sdk/wire.ts";
import { ConfigError, checkValues, type Values, type Variant } from "./config.ts";
import type { ConfigAsk } from "./ingest.ts";
import { VERSION } from "./validate.ts";

export type Condition =
	| { attr: "platform" | "runtime" | "country"; op: "is" | "is_not"; values: string[] }
	| { attr: "version"; op: "is" | "is_not" | ">=" | "<"; values: string[] }
	| { segment: string }; // saved segment id, daily membership (Task 2)
export type Audience = { match: "all" | "any"; conditions: Condition[] };
export type ConfigRule = { id: string; name: string; audience: Audience | null; rollout: number; values: Values };
/** What publishLive writes to KV. */
export type LiveDoc = {
	v: number;
	values: Values;
	rules: ConfigRule[];
	experiments: { id: string; variants: Variant[]; audience: Audience | null; traffic: number }[];
};

export const MAX_RULES = 20;
const MAX_CONDITIONS = 10;
const MAX_NAME = 80;
// Each rule's values are held to 32 KB like the base values; together they stay small enough to read on every request.
const MAX_RULES_BYTES = 64 * 1024;
const COUNTRY = /^[A-Z]{2}$/;
const ATTRS = ["platform", "runtime", "version", "country"] as const;
const OPS = ["is", "is_not"] as const;
const VERSION_OPS = ["is", "is_not", ">=", "<"] as const;

// An own property of a parsed JSON object, or undefined: never one an object inherits.
const field = (o: unknown, key: string): unknown =>
	o !== null && typeof o === "object" && !Array.isArray(o) && Object.hasOwn(o, key)
		? (o as Record<string, unknown>)[key]
		: undefined;
// Untrusted text, shown back in a refusal: quoted and cut short.
const shown = (v: unknown) => (JSON.stringify(v) ?? "nothing").slice(0, 64);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

function checkValue(attr: (typeof ATTRS)[number], v: unknown, where: string): string {
	const ok =
		typeof v === "string" &&
		(attr === "platform"
			? isPlatform(v)
			: attr === "runtime"
				? isRuntime(v)
				: attr === "country"
					? COUNTRY.test(v)
					: VERSION.test(v));
	if (ok) return v;
	const what = {
		platform: `a platform (${PLATFORMS.join(", ")})`,
		runtime: `a runtime (${RUNTIMES.join(", ")})`,
		country: "a country: use two capital letters, like DE",
		version: "a version: letters, digits and . _ + - (up to 32 characters)",
	}[attr];
	throw new ConfigError(`${where}: ${shown(v)} is not ${what}.`);
}

function checkCondition(c: unknown, where: string): Condition {
	const segment = field(c, "segment");
	if (segment !== undefined) {
		if (typeof segment !== "string" || !NAME.test(segment))
			throw new ConfigError(`${where}: a segment id uses letters, digits and _ . : / - (up to 64 characters).`);
		return { segment };
	}
	const attr = field(c, "attr");
	if (!oneOf(ATTRS, attr))
		throw new ConfigError(
			`${where}: a condition is on platform, runtime, version or country, or names a saved segment ({"segment": id}).`,
		);
	const values = field(c, "values");
	if (!Array.isArray(values) || !values.length)
		throw new ConfigError(`${where}: a ${attr} condition needs at least one value.`);
	const clean = values.map((v: unknown) => checkValue(attr, v, where));
	const op = field(c, "op");
	if (attr === "version") {
		if (!oneOf(VERSION_OPS, op)) throw new ConfigError(`${where}: version conditions use "is", "is_not", ">=" or "<".`);
		if ((op === ">=" || op === "<") && clean.length !== 1)
			throw new ConfigError(`${where}: "${op}" compares with one version.`);
		return { attr, op, values: clean };
	}
	if (!oneOf(OPS, op)) throw new ConfigError(`${where}: ${attr} conditions use "is" or "is_not".`);
	return { attr, op, values: clean };
}

export function checkAudience(a: unknown, where: string): Audience | null {
	if (a === null || a === undefined) return null;
	const match = field(a, "match");
	if (match !== "all" && match !== "any")
		throw new ConfigError(`${where}: an audience has match "all" or "any" and a list of conditions.`);
	const conditions = field(a, "conditions");
	if (!Array.isArray(conditions) || !conditions.length || conditions.length > MAX_CONDITIONS)
		throw new ConfigError(`${where}: an audience has 1 to ${MAX_CONDITIONS} conditions.`);
	return { match, conditions: conditions.map((c: unknown) => checkCondition(c, where)) };
}

/** A config's rules as published: refused with a ConfigError (a 400) that says what to fix. */
export function checkRules(rules: unknown): ConfigRule[] {
	if (!Array.isArray(rules)) throw new ConfigError("Rules must be a list of rules (an empty list for none).");
	if (rules.length > MAX_RULES)
		throw new ConfigError(`A config has at most ${MAX_RULES} rules. Merge some, or move shared values into the base.`);
	const seen = new Set<string>();
	const clean = rules.map((r: unknown): ConfigRule => {
		const id = field(r, "id");
		if (typeof id !== "string" || !NAME.test(id))
			throw new ConfigError("Rule id uses letters, digits and _ . : / - (e.g. ios_speed).");
		if (seen.has(id)) throw new ConfigError(`Two rules are both "${id}".`);
		seen.add(id);
		const where = `Rule "${id}"`;
		const name = field(r, "name") ?? "";
		if (typeof name !== "string" || name.length > MAX_NAME)
			throw new ConfigError(`${where}: its name is text of up to ${MAX_NAME} characters.`);
		const rollout = field(r, "rollout");
		if (typeof rollout !== "number" || !Number.isInteger(rollout) || rollout < 0 || rollout > 100)
			throw new ConfigError(`${where}: rollout is a whole number from 0 to 100 (the percentage of installs).`);
		return {
			id,
			name: name || id,
			audience: checkAudience(field(r, "audience"), where),
			rollout,
			values: checkValues(field(r, "values") ?? {}),
		};
	});
	if (JSON.stringify(clean).length > MAX_RULES_BYTES)
		throw new ConfigError("Rules are larger than 64 KB. Move values every rule shares into the base values.");
	return clean;
}

function partCmp(a: string, b: string): number {
	const [, an, ar] = /^(\d*)(.*)$/s.exec(a)!;
	const [, bn, br] = /^(\d*)(.*)$/s.exec(b)!;
	const d = Number(an || 0) - Number(bn || 0);
	if (d) return Math.sign(d);
	if (ar === br) return 0;
	// A suffix (1.2.0-beta) comes before the release it leads to (1.2.0).
	if (!ar) return 1;
	if (!br) return -1;
	return ar < br ? -1 : 1;
}

/** Compares versions part by part, numbers as numbers: 1.10.0 > 1.9.2, 1.2 = 1.2.0, 1.2.0-beta < 1.2.0. */
export function versionCmp(a: string, b: string): number {
	const pa = a.split(".");
	const pb = b.split(".");
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = partCmp(pa[i] ?? "0", pb[i] ?? "0");
		if (d) return d;
	}
	return 0;
}

// What the install didn't say (or said in a way the batch rules refuse) matches no condition, "is_not" included.
function matches(c: Condition, ask: ConfigAsk, members: Set<string>): boolean {
	if ("segment" in c) return members.has(c.segment);
	const have = ask[c.attr];
	if (have === null) return false;
	if (c.attr === "version" && c.op === ">=") return versionCmp(have, c.values[0]) >= 0;
	if (c.attr === "version" && c.op === "<") return versionCmp(have, c.values[0]) < 0;
	const hit = c.attr === "version" ? c.values.some((v) => versionCmp(have, v) === 0) : c.values.includes(have);
	return c.op === "is" ? hit : !hit;
}

/** Whether the install is in the audience. No audience is everyone with an install id; no install id is nobody. */
export function inAudience(a: Audience | null, ask: ConfigAsk, members: Set<string>): boolean {
	if (ask.install === null) return false;
	if (a === null) return true;
	const hit = (c: Condition) => matches(c, ask, members);
	return a.match === "all" ? a.conditions.every(hit) : a.conditions.some(hit);
}

/** Whether the install is within `percent`: its bucket for this salt never changes, so it stays in as the percent grows. */
export const inRollout = (install: string, salt: string, percent: number): boolean =>
	(fnv1a(`${install}:${salt}`) % 10000) / 100 < percent;

type LiveExperiment = LiveDoc["experiments"][number];
const forEveryone = (e: LiveExperiment) => e.audience === null && e.traffic >= 100;
const gets = (e: LiveExperiment, ask: ConfigAsk, members: Set<string>) =>
	forEveryone(e) ||
	(ask.install !== null &&
		inAudience(e.audience, ask, members) &&
		inRollout(ask.install, `${e.id}:traffic`, e.traffic));

/** The saved segments a live rule or running experiment names, each once: the ones the daily refresh writes members
 *  for, and when there are none GET /v1/c reads no membership. */
export function segmentsOf(live: LiveDoc): string[] {
	const named = new Set<string>();
	for (const { audience } of [...live.rules, ...live.experiments])
		for (const c of audience?.conditions ?? []) if ("segment" in c) named.add(c.segment);
	return [...named];
}

/** Whether any answer depends on who asks: then an answer for an install is private to it. */
export const targeted = (live: LiveDoc): boolean => live.rules.length > 0 || !live.experiments.every(forEveryone);

/** The config one install gets: rules in order over the base values (a later rule wins per key), and the experiments
 *  it is in. Without ask.install no rule applies, nor any experiment with an audience or traffic below 100. */
export function resolve(
	live: LiveDoc,
	ask: ConfigAsk,
	members: Set<string>,
): { v: number; values: Values; experiments: { id: string; variants: Variant[] }[] } {
	const entries = Object.entries(live.values);
	const install = ask.install;
	if (install !== null)
		for (const r of live.rules)
			if (inAudience(r.audience, ask, members) && inRollout(install, r.id, r.rollout))
				entries.push(...Object.entries(r.values));
	return {
		v: live.v,
		// fromEntries defines each key, so a key named __proto__ stays an ordinary key.
		values: Object.fromEntries(entries),
		experiments: live.experiments.filter((e) => gets(e, ask, members)).map(({ id, variants }) => ({ id, variants })),
	};
}

type Stored = Omit<LiveDoc, "rules" | "experiments"> & {
	rules?: ConfigRule[];
	experiments: (Omit<LiveExperiment, "audience" | "traffic"> & { audience?: Audience | null; traffic?: number })[];
};
/** The live document from KV. One written before rules existed has none, and its experiments are for everyone. */
export function readLive(text: string | null): LiveDoc {
	if (text === null) return { v: 0, values: {}, rules: [], experiments: [] };
	const doc = JSON.parse(text) as Stored; // written only by publishLive
	return {
		v: doc.v,
		values: doc.values,
		rules: doc.rules ?? [],
		experiments: doc.experiments.map((e) => ({
			id: e.id,
			variants: e.variants,
			audience: e.audience ?? null,
			traffic: e.traffic ?? 100,
		})),
	};
}

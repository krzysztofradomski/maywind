// Who gets which config: the half of src/targeting.ts that decides, with no Worker in it, so the admin's preview runs
// the very code GET /v1/c does. A rule gives other values to an audience (platform, runtime, version, country or a
// saved segment) or to a percentage of installs; an experiment can be for an audience or a share of traffic. An install
// that doesn't say who it is (an SDK from before rules) gets the base values and only the experiments for everyone.

import { fnv1a, type Platform, type Runtime } from "../sdk/wire.ts";

export type Values = Record<string, string | number | boolean | null | object>;
export type Variant = { name: string; weight: number; values: Values };

/** Who is asking for config: each part checked with the batch rules, a bad one becomes null and never a refusal. */
export type ConfigAsk = {
	install: string | null;
	platform: Platform | null;
	runtime: Runtime | null;
	version: string | null;
	country: string | null;
};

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

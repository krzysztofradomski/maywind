// Who gets which config. A rule gives other values to an audience (platform, runtime, version, country or a saved
// segment) or to a percentage of installs; an experiment can be for an audience or a share of traffic. The Worker
// resolves the live document for each GET /v1/c, so rules and audiences never reach a game: it gets the same shape as
// before (v, values, experiments), already worked out for the install that asked. An install that doesn't say who it is
// (an SDK from before rules) gets the base values and only the experiments that are for everyone.

// Who gets which config, the half that checks what an admin sends: rules and audiences are refused with a plain reason
// here, and the deciding (src/resolve.ts) is re-exported so the Worker keeps one place to import it from. The Worker
// resolves the live document for each GET /v1/c, so rules and audiences never reach a game: it gets the same shape as
// before (v, values, experiments), already worked out for the install that asked.

import { isPlatform, isRuntime, NAME, PLATFORMS, RUNTIMES } from "../sdk/wire.ts";
import { ConfigError, checkValues } from "./config.ts";
import type { Audience, Condition, ConfigRule } from "./resolve.ts";
import { VERSION } from "./validate.ts";

export type { Audience, Condition, ConfigRule, LiveDoc } from "./resolve.ts";
export { inAudience, inRollout, readLive, resolve, segmentsOf, targeted, versionCmp } from "./resolve.ts";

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

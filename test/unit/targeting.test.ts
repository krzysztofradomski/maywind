// Config rules and who gets what (src/targeting.ts): pure functions over the live document and the asking install.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError } from "../../src/config.ts";
import type { ConfigAsk } from "../../src/resolve.ts";
import {
	type Audience,
	type Condition,
	type ConfigRule,
	checkRules,
	inAudience,
	inRollout,
	type LiveDoc,
	readLive,
	resolve,
	segmentsOf,
	targeted,
	versionCmp,
} from "../../src/targeting.ts";

const doc = (over: Partial<LiveDoc> = {}): LiveDoc => ({ v: 1, values: {}, rules: [], experiments: [], ...over });
let ruleN = 0;
const rule = (over: Partial<ConfigRule> = {}): ConfigRule => ({
	id: `r${++ruleN}`,
	name: "A rule",
	audience: null,
	rollout: 100,
	values: {},
	...over,
});
const aud = (...conditions: Condition[]): Audience => ({ match: "all", conditions });
const ask = (over: Partial<ConfigAsk> = {}): ConfigAsk => ({
	install: "install-0001",
	platform: null,
	runtime: null,
	version: null,
	country: null,
	...over,
});
const none = new Set<string>();
const ids = Array.from({ length: 10_000 }, (_, n) => `install-${String(n).padStart(6, "0")}`);
const two = [
	{ name: "a", weight: 1, values: {} },
	{ name: "b", weight: 1, values: {} },
];

test("an iOS rule changes the value only for iOS installs", () => {
	const live = doc({
		values: { speed: 1 },
		rules: [rule({ audience: aud({ attr: "platform", op: "is", values: ["ios"] }), values: { speed: 2 } })],
	});
	assert.equal(resolve(live, ask({ platform: "ios" }), none).values.speed, 2);
	assert.equal(resolve(live, ask({ platform: "android" }), none).values.speed, 1);
	assert.equal(resolve(live, ask({ install: null, platform: "ios" }), none).values.speed, 1); // old SDK
});

test("an old SDK gets the base values and only untargeted experiments", () => {
	const live = doc({
		values: { speed: 1 },
		rules: [rule({ values: { speed: 9 } })], // everyone with an install id
		experiments: [
			{ id: "open", variants: two, audience: null, traffic: 100 },
			{ id: "ios_only", variants: two, audience: aud({ attr: "platform", op: "is", values: ["ios"] }), traffic: 100 },
			{ id: "tenth", variants: two, audience: null, traffic: 10 },
		],
	});
	const old = resolve(live, ask({ install: null, platform: "ios" }), none);
	assert.deepEqual(old, { v: 1, values: { speed: 1 }, experiments: [{ id: "open", variants: two }] });
	const asked = resolve(live, ask({ platform: "ios" }), none);
	assert.equal(asked.values.speed, 9);
	assert.deepEqual(
		asked.experiments.map((e) => e.id),
		["open", "ios_only", ...(inRollout("install-0001", "tenth:traffic", 10) ? ["tenth"] : [])],
	);
	assert.deepEqual(
		resolve(live, ask({ platform: "android" }), none).experiments.map((e) => e.id),
		asked.experiments.map((e) => e.id).filter((id) => id !== "ios_only"),
	);
});

test("rules apply in order over the base values, and a later rule wins per key", () => {
	const live = doc({
		values: { speed: 1, title: "Hi", coins: 10 },
		rules: [rule({ values: { speed: 2, coins: 20 } }), rule({ values: { speed: 3 } })],
	});
	assert.deepEqual(resolve(live, ask(), none).values, { speed: 3, title: "Hi", coins: 20 });
	assert.deepEqual(live.values, { speed: 1, title: "Hi", coins: 10 }, "the document is not changed");
	// A key that would set an object's prototype is an ordinary key in the answer.
	const proto = doc({ rules: [rule({ values: JSON.parse('{"__proto__":{"polluted":1}}') as ConfigRule["values"] })] });
	const values = resolve(proto, ask(), none).values;
	assert.equal(Object.getPrototypeOf(values), Object.prototype);
	assert.ok(Object.hasOwn(values, "__proto__"));
});

test("rollout keeps an install in as the percentage grows", () => {
	const inAt = (p: number) => ids.filter((i) => inRollout(i, "r1", p));
	const ten = new Set(inAt(10));
	const fifty = new Set(inAt(50));
	assert.ok([...ten].every((i) => fifty.has(i)));
	assert.ok(Math.abs(fifty.size - 5000) < 300, String(fifty.size));
	assert.ok(Math.abs(ten.size - 1000) < 150, String(ten.size));
	assert.equal(inAt(0).length, 0);
	assert.equal(inAt(100).length, ids.length);
	assert.notDeepEqual(
		inAt(50),
		ids.filter((i) => inRollout(i, "r2", 50)),
		"each rule draws its own installs",
	);
});

test("a rule at 0% applies to nobody and at 100% to every install that asks with its id", () => {
	const live = (rollout: number) => doc({ values: { x: 0 }, rules: [rule({ rollout, values: { x: 1 } })] });
	assert.equal(resolve(live(0), ask(), none).values.x, 0);
	assert.equal(resolve(live(100), ask(), none).values.x, 1);
	assert.equal(resolve(live(100), ask({ install: null }), none).values.x, 0);
});

test("versionCmp", () => {
	assert.ok(versionCmp("1.10.0", "1.9.2") > 0);
	assert.ok(versionCmp("1.2.0-beta", "1.2.0") < 0);
	assert.ok(versionCmp("1.2.0", "1.2.0-beta") > 0);
	assert.equal(versionCmp("1.2", "1.2.0"), 0);
	assert.equal(versionCmp("1.2.0", "1.2.0"), 0);
	assert.ok(versionCmp("2", "1.99.99") > 0);
	assert.ok(versionCmp("1.2.0-alpha", "1.2.0-beta") < 0);
	assert.ok(versionCmp("1.2.0-beta.2", "1.2.0-beta.10") < 0);
	assert.ok(versionCmp("1.1.9", "1.2.0-beta") < 0, "a pre-release still comes after the release before it");
});

test("each condition matches on the asking install's platform, runtime, version, country or segments", () => {
	const is = (c: Condition, a: Partial<ConfigAsk>, members = none) => inAudience(aud(c), ask(a), members);
	assert.equal(is({ attr: "platform", op: "is_not", values: ["ios"] }, { platform: "android" }), true);
	assert.equal(is({ attr: "platform", op: "is_not", values: ["ios"] }, { platform: "ios" }), false);
	assert.equal(is({ attr: "runtime", op: "is", values: ["app"] }, { runtime: "app" }), true);
	assert.equal(is({ attr: "country", op: "is", values: ["DE", "PL"] }, { country: "PL" }), true);
	assert.equal(is({ attr: "country", op: "is", values: ["DE"] }, { country: "PL" }), false);
	assert.equal(is({ attr: "version", op: ">=", values: ["1.2"] }, { version: "1.10.0" }), true);
	assert.equal(is({ attr: "version", op: ">=", values: ["1.2"] }, { version: "1.1.9" }), false);
	assert.equal(is({ attr: "version", op: "<", values: ["1.2"] }, { version: "1.2.0-rc1" }), true);
	assert.equal(is({ attr: "version", op: "is", values: ["1.2"] }, { version: "1.2.0" }), true);
	assert.equal(is({ attr: "version", op: "is_not", values: ["1.2", "1.3"] }, { version: "1.3.0" }), false);
	// What the install didn't say (or said badly) matches no condition, either way round.
	assert.equal(is({ attr: "country", op: "is_not", values: ["DE"] }, { country: null }), false);
	assert.equal(is({ attr: "version", op: "<", values: ["9"] }, { version: null }), false);
	assert.equal(is({ segment: "payers" }, {}, new Set(["payers"])), true);
	assert.equal(is({ segment: "payers" }, {}), false);
});

test("an audience matches all or any of its conditions; no audience is everyone with an install id", () => {
	const ios: Condition = { attr: "platform", op: "is", values: ["ios"] };
	const de: Condition = { attr: "country", op: "is", values: ["DE"] };
	const iosInPl = ask({ platform: "ios", country: "PL" });
	assert.equal(inAudience({ match: "all", conditions: [ios, de] }, iosInPl, none), false);
	assert.equal(inAudience({ match: "any", conditions: [ios, de] }, iosInPl, none), true);
	assert.equal(inAudience(null, iosInPl, none), true);
	assert.equal(inAudience(null, ask({ install: null }), none), false);
	assert.equal(inAudience({ match: "any", conditions: [ios] }, ask({ install: null, platform: "ios" }), none), false);
});

test("a document written before rules existed reads as no rules, no audience and full traffic", () => {
	const old = readLive(JSON.stringify({ v: 3, values: { a: 1 }, experiments: [{ id: "e", variants: two }] }));
	assert.deepEqual(old, {
		v: 3,
		values: { a: 1 },
		rules: [],
		experiments: [{ id: "e", variants: two, audience: null, traffic: 100 }],
	});
	assert.equal(targeted(old), false);
	assert.deepEqual(readLive(null), doc({ v: 0 }));
	assert.equal(targeted(doc({ rules: [rule()] })), true);
	assert.equal(targeted(doc({ experiments: [{ id: "e", variants: two, audience: null, traffic: 50 }] })), true);
	assert.equal(targeted(doc({ experiments: [{ id: "e", variants: two, audience: aud(), traffic: 100 }] })), true);
});

test("segmentsOf lists the saved segments a live rule or running experiment names, once each", () => {
	const payers: Condition = { segment: "payers" };
	const whales: Condition = { segment: "whales" };
	const ios: Condition = { attr: "platform", op: "is", values: ["ios"] };
	assert.deepEqual(segmentsOf(doc({ rules: [rule({ audience: aud(ios) }), rule()] })), []);
	const live = doc({
		rules: [rule({ audience: { match: "any", conditions: [ios, payers] } }), rule({ audience: aud(payers) })],
		experiments: [
			{ id: "e", variants: two, audience: aud(whales, ios), traffic: 100 },
			{ id: "f", variants: two, audience: null, traffic: 100 },
		],
	});
	assert.deepEqual(segmentsOf(live), ["payers", "whales"]);
});

test("checkRules keeps what a rule needs and refuses the rest with a message that says what to fix", () => {
	const ok = checkRules([
		{
			id: "ios_speed",
			audience: { match: "any", conditions: [{ attr: "platform", op: "is", values: ["ios"] }, { segment: "payers" }] },
			rollout: 25,
			values: { speed: 2 },
			extra: "dropped",
		},
	]);
	assert.deepEqual(ok, [
		{
			id: "ios_speed",
			name: "ios_speed",
			audience: { match: "any", conditions: [{ attr: "platform", op: "is", values: ["ios"] }, { segment: "payers" }] },
			rollout: 25,
			values: { speed: 2 },
		},
	]);
	assert.deepEqual(checkRules([]), []);

	const refused = (rules: unknown) => {
		try {
			checkRules(rules);
		} catch (e) {
			assert.ok(e instanceof ConfigError, String(e));
			return e.message;
		}
		return "";
	};
	const r = (over: Record<string, unknown>) => [{ id: "r", rollout: 100, values: {}, audience: null, ...over }];
	const cond = (c: unknown) => r({ audience: { match: "all", conditions: [c] } });
	assert.match(refused({}), /list of rules/);
	assert.match(refused(null), /list of rules/);
	assert.match(refused(Array.from({ length: 21 }, (_, n) => r({ id: `r${n}` })[0])), /at most 20 rules/);
	assert.match(refused([null]), /Rule id uses/);
	assert.match(refused(r({ id: "has space" })), /Rule id uses/);
	assert.match(refused([...r({}), ...r({})]), /Two rules are both "r"/);
	assert.match(refused(r({ name: "x".repeat(81) })), /name.*80/);
	for (const rollout of [-1, 101, 50.5, "50", null, Number.NaN])
		assert.match(refused(r({ rollout })), /whole number from 0 to 100/, String(rollout));
	assert.match(refused(r({ values: { "bad key": 1 } })), /Bad config key/);
	assert.match(refused(r({ audience: "ios" })), /match "all" or "any"/);
	assert.match(refused(r({ audience: { match: "most", conditions: [] } })), /match "all" or "any"/);
	assert.match(refused(r({ audience: { match: "all", conditions: [] } })), /1 to 10 conditions/);
	const eleven = Array.from({ length: 11 }, () => ({ attr: "platform", op: "is", values: ["ios"] }));
	assert.match(refused(r({ audience: { match: "all", conditions: eleven } })), /1 to 10 conditions/);
	assert.match(refused(cond({ attr: "ip", op: "is", values: ["x"] })), /platform, runtime, version or country/);
	assert.match(refused(cond({ attr: "platform", op: ">=", values: ["ios"] })), /"is" or "is_not"/);
	assert.match(refused(cond({ attr: "version", op: "~", values: ["1"] })), /"is", "is_not", ">=" or "<"/);
	assert.match(refused(cond({ attr: "platform", op: "is", values: ["amiga"] })), /"amiga" is not a platform/);
	assert.match(refused(cond({ attr: "runtime", op: "is", values: ["cloud"] })), /"cloud" is not a runtime/);
	assert.match(refused(cond({ attr: "country", op: "is", values: ["de"] })), /"de" is not a country/);
	assert.match(refused(cond({ attr: "version", op: "is", values: ["1 2"] })), /"1 2" is not a version/);
	assert.match(refused(cond({ attr: "platform", op: "is", values: [] })), /at least one value/);
	assert.match(refused(cond({ attr: "platform", op: "is", values: "ios" })), /at least one value/);
	assert.match(refused(cond({ attr: "version", op: ">=", values: ["1", "2"] })), /one version/);
	assert.match(refused(cond({ segment: "no such!" })), /segment id/);
	assert.match(refused(cond(null)), /platform, runtime, version or country/);
	// Keys that every object has are not conditions or rules.
	assert.match(refused(cond({ attr: "constructor", op: "is", values: ["x"] })), /platform, runtime/);
	assert.match(refused(r({ values: { big: "x".repeat(33_000) } })), /larger than 32 KB/);
	assert.match(
		refused(Array.from({ length: 20 }, (_, n) => r({ id: `r${n}`, values: { v: "x".repeat(4000) } })[0])),
		/Rules are larger than 64 KB/,
	);
});

test("a 10% traffic experiment reaches about 10% of installs", () => {
	const live = doc({ experiments: [{ id: "tenth", variants: two, audience: null, traffic: 10 }] });
	let got = 0;
	for (let n = 0; n < 2000; n++) if (resolve(live, ask({ install: `install-${n}` }), none).experiments.length) got++;
	assert.ok(got > 140 && got < 260, `${got} of 2000`);
});

test("an experiment for version >= 1.2 is not served to 1.1", () => {
	const audience = aud({ attr: "version", op: ">=", values: ["1.2"] });
	const live = doc({ experiments: [{ id: "new", variants: two, audience, traffic: 100 }] });
	assert.equal(resolve(live, ask({ version: "1.1" }), none).experiments.length, 0);
	assert.equal(resolve(live, ask({ version: "1.2" }), none).experiments.length, 1);
});

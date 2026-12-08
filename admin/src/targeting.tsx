// Who gets what: the audience builder shared by config rules and experiments, the rules list, and the preview that
// shows which values an install of a given kind would get. The types and the matching come from src/resolve.ts, so
// the preview answers exactly as the Worker does.
import { useState } from "preact/hooks";
import { PLATFORMS, RUNTIMES } from "../../sdk/wire.ts";
import {
	type Audience,
	type Condition,
	type ConfigAsk,
	type ConfigRule,
	inAudience,
	resolve,
} from "../../src/resolve.ts";
import { Icon } from "./widgets.tsx";

export type SegmentRef = { id: string; name: string };
type Value = string | number | boolean | null | object;

/** What to say next to a segment condition: membership is written once a day. */
export const SEGMENT_NOTE = "A new or edited segment takes effect after the next daily refresh.";

const ATTRS = [
	["platform", "Platform"],
	["runtime", "Runtime"],
	["version", "Version"],
	["country", "Country"],
	["segment", "Saved segment"],
] as const;
type Attr = (typeof ATTRS)[number][0];
const attrOf = (c: Condition): Attr => ("segment" in c ? "segment" : c.attr);
const VERSION_OPS = ["is", "is_not", ">=", "<"] as const;
const OP_TEXT: Record<string, string> = { is: "is", is_not: "is not", ">=": "is at least", "<": "is below" };

/** The saved segments an audience names that no longer exist (once the list has loaded). */
export const goneSegments = (a: Audience | null, segments: SegmentRef[] | null): string[] =>
	segments === null
		? []
		: (a?.conditions ?? []).flatMap((c) =>
				"segment" in c && !segments.some((s) => s.id === c.segment) ? [c.segment] : [],
			);

/** An audience in words, for a summary line. */
export function audienceText(a: Audience | null, segments: SegmentRef[] | null): string {
	if (!a) return "everyone";
	const part = (c: Condition) =>
		"segment" in c
			? `in the segment “${segments?.find((s) => s.id === c.segment)?.name ?? c.segment}”`
			: `${c.attr} ${OP_TEXT[c.op]} ${c.values.join(" or ")}`;
	return a.conditions.map(part).join(a.match === "all" ? " and " : " or ");
}

const blankCondition = (attr: Attr, segments: SegmentRef[]): Condition =>
	attr === "segment" ? { segment: segments[0]?.id ?? "" } : { attr, op: "is", values: [""] };

function ConditionRow(p: {
	c: Condition;
	segments: SegmentRef[];
	known: boolean;
	onChange: (c: Condition) => void;
	onRemove: () => void;
}) {
	const { c, segments } = p;
	return (
		<div class="row">
			<select
				class="select"
				aria-label="Condition on"
				value={attrOf(c)}
				onChange={(e) => p.onChange(blankCondition(e.currentTarget.value as Attr, segments))}
			>
				{ATTRS.map(([k, label]) => (
					<option key={k} value={k}>
						{label}
					</option>
				))}
			</select>
			{"segment" in c ? (
				<>
					<select
						class="select"
						aria-label="Segment"
						value={c.segment}
						onChange={(e) => p.onChange({ segment: e.currentTarget.value })}
					>
						{c.segment === "" && <option value="">Pick a segment</option>}
						{c.segment !== "" && !p.known && <option value={c.segment}>{c.segment} (deleted)</option>}
						{segments.map((s) => (
							<option key={s.id} value={s.id}>
								{s.name}
							</option>
						))}
					</select>
					<span class="muted">{SEGMENT_NOTE}</span>
				</>
			) : (
				<>
					<select
						class="select"
						aria-label="Operator"
						value={c.op}
						onChange={(e) => p.onChange({ ...c, op: e.currentTarget.value } as Condition)}
					>
						{(c.attr === "version" ? VERSION_OPS : (["is", "is_not"] as const)).map((o) => (
							<option key={o} value={o}>
								{OP_TEXT[o]}
							</option>
						))}
					</select>
					<input
						class="input"
						aria-label="Value"
						list={`mw-aud-${c.attr}`}
						placeholder={c.attr === "country" ? "DE" : c.attr === "version" ? "1.4.0" : "ios"}
						value={c.values.join(",")}
						onInput={(e) => p.onChange({ ...c, values: e.currentTarget.value.split(",").map((v) => v.trim()) })}
					/>
				</>
			)}
			<button type="button" class="tool" title="Remove this condition" onClick={p.onRemove}>
				<Icon name="x" />
			</button>
		</div>
	);
}

/** Conditions as rows. No audience is everyone; the list sets how many of the conditions must hold. */
export function AudienceEditor(p: {
	audience: Audience | null;
	segments: SegmentRef[] | null;
	onChange: (a: Audience | null) => void;
}) {
	const { audience: a, segments } = p;
	const list = segments ?? [];
	const gone = goneSegments(a, segments);
	return (
		<div class="stack">
			<datalist id="mw-aud-platform">
				{PLATFORMS.map((v) => (
					<option key={v} value={v} />
				))}
			</datalist>
			<datalist id="mw-aud-runtime">
				{RUNTIMES.map((v) => (
					<option key={v} value={v} />
				))}
			</datalist>
			{!a ? (
				<div class="row">
					<span class="grow">Everyone</span>
					<button
						type="button"
						class="btn small"
						onClick={() => p.onChange({ match: "all", conditions: [blankCondition("platform", list)] })}
					>
						Limit to an audience
					</button>
				</div>
			) : (
				<>
					<div class="row">
						<select
							class="select"
							aria-label="Match"
							value={a.match}
							onChange={(e) => p.onChange({ ...a, match: e.currentTarget.value as Audience["match"] })}
						>
							<option value="all">All of these</option>
							<option value="any">Any of these</option>
						</select>
						<button type="button" class="btn small quiet" onClick={() => p.onChange(null)}>
							Everyone
						</button>
					</div>
					{a.conditions.map((c, i) => (
						<ConditionRow
							key={i}
							c={c}
							segments={list}
							known={!("segment" in c) || segments === null || list.some((s) => s.id === c.segment)}
							onChange={(next) => p.onChange({ ...a, conditions: a.conditions.map((x, k) => (k === i ? next : x)) })}
							onRemove={() => {
								const conditions = a.conditions.filter((_, k) => k !== i);
								p.onChange(conditions.length ? { ...a, conditions } : null);
							}}
						/>
					))}
					<div class="row">
						<button
							type="button"
							class="btn small"
							onClick={() => p.onChange({ ...a, conditions: [...a.conditions, blankCondition("platform", list)] })}
						>
							<Icon name="plus" />
							Add a condition
						</button>
					</div>
				</>
			)}
			{gone.map((id) => (
				<p key={id} class="note bad" role="alert" style={{ margin: 0 }}>
					The segment “{id}” was deleted, so this condition never matches. Pick another segment or remove it.
				</p>
			))}
		</div>
	);
}

// --- rules

/** A rule as it is edited: its values are rows of a key and JSON (or plain text). */
export type RuleDraft = { id: string; name: string; audience: Audience | null; rollout: number; values: ValueRow[] };
type ValueRow = { key: string; raw: string };

export const toDraft = (r: ConfigRule): RuleDraft => ({
	...r,
	values: Object.entries(r.values).map(([key, v]) => ({ key, raw: JSON.stringify(v) })),
});
const parsed = (raw: string): Value => {
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
};
/** An audience without the values still being typed: what the Worker takes. */
export const cleanAudience = (a: Audience | null): Audience | null =>
	a && {
		...a,
		conditions: a.conditions.map(
			(c): Condition => ("segment" in c ? c : { ...c, values: c.values.filter((v) => v !== "") }),
		),
	};

/** The rule the Worker takes: empty conditions dropped, values parsed (what isn't JSON is text). */
export function fromDraft(d: RuleDraft): ConfigRule {
	const audience = cleanAudience(d.audience);
	const values: Record<string, Value> = {};
	for (const r of d.values) {
		if (!r.key.trim()) throw new Error(`Every value in rule “${d.name || d.id}” needs a setting name.`);
		values[r.key.trim()] = parsed(r.raw);
	}
	return { id: d.id.trim(), name: d.name.trim() || d.id.trim(), audience, rollout: d.rollout, values };
}

const slug = (s: string) =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_|_$/g, "")
		.slice(0, 40);

function RuleCard(p: {
	rule: RuleDraft;
	index: number;
	last: boolean;
	segments: SegmentRef[] | null;
	onChange: (r: RuleDraft) => void;
	onMove: (by: -1 | 1) => void;
	onRemove: () => void;
}) {
	const { rule: r } = p;
	const set = (patch: Partial<RuleDraft>) => p.onChange({ ...r, ...patch });
	const setValue = (i: number, patch: Partial<ValueRow>) =>
		set({ values: r.values.map((v, k) => (k === i ? { ...v, ...patch } : v)) });
	return (
		<section class="panel stack" aria-label={`Rule ${p.index + 1}`} style={{ padding: "14px 16px" }}>
			<div class="row">
				<b>Rule {p.index + 1}</b>
				<input
					class="input grow"
					aria-label="Rule name"
					placeholder="What this rule is for"
					value={r.name}
					onInput={(e) => {
						const name = e.currentTarget.value;
						// A new rule's id follows its name until the id is written by hand.
						set({ name, ...(r.id === "" || r.id === slug(r.name) ? { id: slug(name) } : {}) });
					}}
				/>
				<input
					class="input mono"
					aria-label="Rule id"
					placeholder="rule_id"
					value={r.id}
					onInput={(e) => set({ id: e.currentTarget.value })}
				/>
				<button
					type="button"
					class="tool"
					title="Move this rule up"
					disabled={p.index === 0}
					onClick={() => p.onMove(-1)}
				>
					↑
				</button>
				<button type="button" class="tool" title="Move this rule down" disabled={p.last} onClick={() => p.onMove(1)}>
					↓
				</button>
				<button type="button" class="tool" title="Remove this rule" onClick={p.onRemove}>
					<Icon name="x" />
				</button>
			</div>
			<h3>Who gets it</h3>
			<AudienceEditor audience={r.audience} segments={p.segments} onChange={(audience) => set({ audience })} />
			<label class="field">
				<span>
					Rollout: <output>{r.rollout}%</output> of the matching installs
				</span>
				<input
					type="range"
					min={0}
					max={100}
					step={1}
					aria-label="Rollout"
					value={r.rollout}
					onInput={(e) => set({ rollout: Number(e.currentTarget.value) })}
				/>
			</label>
			<h3>Values it sets instead of the base values</h3>
			{r.values.map((v, i) => (
				<div class="row" key={i}>
					<input
						class="input mono"
						aria-label="Rule setting name"
						placeholder="setting_name"
						value={v.key}
						onInput={(e) => setValue(i, { key: e.currentTarget.value })}
					/>
					<input
						class="input grow"
						aria-label="Rule value"
						placeholder='1, true, "text" or {"json": 1}'
						value={v.raw}
						onInput={(e) => setValue(i, { raw: e.currentTarget.value })}
					/>
					<button
						type="button"
						class="tool"
						title="Remove this value"
						onClick={() => set({ values: r.values.filter((_, k) => k !== i) })}
					>
						<Icon name="x" />
					</button>
				</div>
			))}
			<div class="row">
				<button type="button" class="btn small" onClick={() => set({ values: [...r.values, { key: "", raw: "0" }] })}>
					<Icon name="plus" />
					Add a value
				</button>
			</div>
		</section>
	);
}

/** The rules in order: a later rule wins a setting both set. */
export function RulesEditor(p: {
	rules: RuleDraft[];
	segments: SegmentRef[] | null;
	onChange: (r: RuleDraft[]) => void;
}) {
	const { rules } = p;
	const move = (i: number, by: -1 | 1) => {
		const next = [...rules];
		[next[i], next[i + by]] = [next[i + by], next[i]];
		p.onChange(next);
	};
	return (
		<div class="stack">
			<div>
				<h2>Rules</h2>
				<p class="muted">
					A rule gives other values to an audience, or to a share of installs. They apply in order over the settings
					above: when two rules set the same setting, the later one wins.
				</p>
			</div>
			{rules.map((r, i) => (
				<RuleCard
					key={i}
					rule={r}
					index={i}
					last={i === rules.length - 1}
					segments={p.segments}
					onChange={(next) => p.onChange(rules.map((x, k) => (k === i ? next : x)))}
					onMove={(by) => move(i, by)}
					onRemove={() => p.onChange(rules.filter((_, k) => k !== i))}
				/>
			))}
			<div class="row">
				<button
					type="button"
					class="btn"
					onClick={() => p.onChange([...rules, { id: "", name: "", audience: null, rollout: 100, values: [] }])}
				>
					<Icon name="plus" />
					Add a rule
				</button>
			</div>
		</div>
	);
}

// --- preview

/** "Preview as…": the values an install of this kind would get, worked out by the Worker's own resolve(). A rollout
 *  below 100% shows the rule as if the install were inside it; only the audience is being tried here. */
export function Preview(p: { base: Record<string, Value>; rules: () => ConfigRule[]; segments: SegmentRef[] | null }) {
	const [who, setWho] = useState({ platform: "", runtime: "", version: "", country: "", segment: "" });
	const set = (patch: Partial<typeof who>) => setWho({ ...who, ...patch });
	let shown: { values: Record<string, Value>; applied: string[] } | string;
	try {
		const rules = p.rules().map((r) => ({ ...r, rollout: r.rollout > 0 ? 100 : 0 }));
		const ask = {
			install: "preview",
			platform: who.platform || null,
			runtime: who.runtime || null,
			version: who.version.trim() || null,
			country: who.country.trim().toUpperCase() || null,
		} as ConfigAsk; // platform and runtime come from the lists in this form
		const members = new Set(who.segment ? [who.segment] : []);
		const live = { v: 0, values: p.base, rules, experiments: [] };
		shown = {
			values: resolve(live, ask, members).values as Record<string, Value>,
			applied: rules
				.filter((r) => r.rollout > 0 && inAudience(r.audience, ask, members))
				.map((r) => r.name || r.id || "a new rule"),
		};
	} catch (err) {
		shown = (err as Error).message;
	}
	return (
		<div class="panel stack">
			<div>
				<h2>Preview as…</h2>
				<p>Pick who is asking and see the values they would get with the rules above, published or not.</p>
			</div>
			<div class="row">
				<label class="field">
					<span>Platform</span>
					<select class="select" value={who.platform} onChange={(e) => set({ platform: e.currentTarget.value })}>
						<option value="">Not said</option>
						{PLATFORMS.map((v) => (
							<option key={v} value={v}>
								{v}
							</option>
						))}
					</select>
				</label>
				<label class="field">
					<span>Runtime</span>
					<select class="select" value={who.runtime} onChange={(e) => set({ runtime: e.currentTarget.value })}>
						<option value="">Not said</option>
						{RUNTIMES.map((v) => (
							<option key={v} value={v}>
								{v}
							</option>
						))}
					</select>
				</label>
				<label class="field">
					<span>Version</span>
					<input
						class="input"
						placeholder="1.4.0"
						value={who.version}
						onInput={(e) => set({ version: e.currentTarget.value })}
					/>
				</label>
				<label class="field">
					<span>Country</span>
					<input
						class="input"
						placeholder="DE"
						maxLength={2}
						value={who.country}
						onInput={(e) => set({ country: e.currentTarget.value })}
					/>
				</label>
				<label class="field">
					<span>In segment</span>
					<select class="select" value={who.segment} onChange={(e) => set({ segment: e.currentTarget.value })}>
						<option value="">None</option>
						{(p.segments ?? []).map((s) => (
							<option key={s.id} value={s.id}>
								{s.name}
							</option>
						))}
					</select>
				</label>
			</div>
			{typeof shown === "string" ? (
				<p class="note bad" role="alert" style={{ margin: 0 }}>
					{shown}
				</p>
			) : (
				<div class="stack" role="status" aria-label="Resolved values">
					<p class="muted">
						{shown.applied.length ? `Rules that apply: ${shown.applied.join(", ")}.` : "No rule applies."}
					</p>
					<table class="data">
						<tbody>
							{Object.entries(shown.values).map(([k, v]) => (
								<tr key={k}>
									<td class="text mono">{k}</td>
									<td class="text mono">{JSON.stringify(v)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

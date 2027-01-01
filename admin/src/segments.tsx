// The Segments page: a game's saved segments, and a rule builder for one. Each rule is a row of selects and inputs.
// The count under the rules is the Worker's answer for exactly what is on screen, so a rule it can't use says why.
// What other tools call behavioural cohorts are segments here: did, did_not, spent and field rules pick installs by
// what they did, and the cohort heatmap or retention curve narrowed by one (or compared across several) shows them.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { STATUS } from "../../sdk/wire.ts";
import { DEFAULT_LOOKBACK_DAYS, type Matcher, type Rule, type SegmentDef } from "../../src/segments.ts";
import { api, can, fmt, type Game, principal, type SavedSegment, useApi, useApp } from "./lib.ts";
import { useChange } from "./team.tsx";
import { Icon } from "./widgets.tsx";

type Kind = Rule["kind"];
const KINDS: [Kind, string][] = [
	["attr", "Platform, runtime, version, country or source"],
	["first_seen", "First seen"],
	["did", "Did something"],
	["did_not", "Never did something"],
	["spent", "Spent"],
	["played", "Played for"],
	["field", "Did something with a field value"],
];
const TYPES: [Matcher["type"], string][] = [
	["session_start", "App launch"],
	["progress", "Stage progress"],
	["design", "Custom event"],
	["business", "Purchase"],
	["resource", "Currency earned or spent"],
	["ad", "Ad"],
	["error", "Error"],
];
// A new rule of each kind, ready to edit.
const FRESH: { [K in Kind]: Extract<Rule, { kind: K }> } = {
	attr: { kind: "attr", attr: "platform", op: "is", values: [] },
	first_seen: { kind: "first_seen", within_days: 7 },
	did: { kind: "did", event: { type: "progress" } },
	did_not: { kind: "did_not", event: { type: "error" } },
	spent: { kind: "spent", op: ">=", amount: 0.01 },
	played: { kind: "played", op: ">=", seconds: 10 },
	field: { kind: "field", event: { type: "design" }, field: "", op: "=", value: "" },
};
// The two rules whose meaning is easy to get wrong, in plain words (R3-12), and how far back a rule that reads events
// looks when it isn't told (R3-25).
const WITHIN = "Days are counted back from the last day of the chart's period.";
const BEFORE = `${DEFAULT_LOOKBACK_DAYS} days before the last day of the chart's period`;
const LOOKBACK = `${WITHIN} Left empty, it looks at the ${BEFORE}.`;
const UNCONVERTED = "Without a currency, amounts in different currencies are added up as they are, without conversion.";

// What a game without segments is offered first: a bot, or a player whose game never drew, is gone within a second.
const STAYED: Draft = {
	id: null,
	name: "Stayed 10 seconds",
	def: { match: "all", rules: [FRESH.played] },
	edited: true,
};

const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
/** An id made from a name: "Kite fliers" is kite_fliers. */
export const slug = (name: string, fallback = "segment") =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 40) || fallback;

type Draft = { id: string | null; name: string; def: SegmentDef; edited: boolean };
const draftOf = (s: SavedSegment): Draft => ({ id: s.id, name: s.name, def: s.def, edited: false });

export function Text({
	label,
	value,
	set,
	off,
	type = "text",
	width = 110,
	placeholder,
	list,
}: {
	label: string;
	value: string | number | undefined;
	set: (v: string) => void;
	off: boolean;
	type?: "text" | "number" | "date";
	width?: number;
	placeholder?: string;
	/** The id of a datalist whose options the field suggests. */
	list?: string;
}) {
	const common = {
		class: "input",
		list,
		"aria-label": label,
		title: label,
		placeholder: placeholder ?? label,
		style: { width: `${width}px` },
		value: value === undefined ? "" : String(value),
		disabled: off,
		onInput: (e: { currentTarget: HTMLInputElement }) => set(e.currentTarget.value),
	};
	// Preact types an input by its type, so each type is written out.
	return type === "number" ? (
		<input type="number" {...common} />
	) : type === "date" ? (
		<input type="date" {...common} />
	) : (
		<input type="text" {...common} />
	);
}

export function Pick<T extends string>({
	label,
	value,
	options,
	set,
	off,
}: {
	label: string;
	value: T;
	options: [T, string][];
	set: (v: T) => void;
	off: boolean;
}) {
	return (
		<select
			class="select"
			aria-label={label}
			title={label}
			value={value}
			disabled={off}
			onChange={(e) => set(e.currentTarget.value as T)}
		>
			{options.map(([v, text]) => (
				<option key={v} value={v}>
					{text}
				</option>
			))}
		</select>
	);
}

/** The game's own names for an event type, offered as a name is typed. */
export const namesFor = (game: Game, type: Matcher["type"]) =>
	type === "design"
		? game.meta.events
		: type === "progress"
			? game.meta.stages
			: type === "resource"
				? game.meta.currencies
				: [];

/** An event's type, name and status. `names` are the game's own names for that type, offered as suggestions under
 *  the datalist id `list`. */
export function EventPick({
	event,
	set,
	off,
	names = [],
	list,
}: {
	event: Matcher;
	set: (m: Matcher) => void;
	off: boolean;
	names?: string[];
	list?: string;
}) {
	const statuses = (STATUS as Record<string, readonly string[] | undefined>)[event.type];
	const suggest = list && names.length > 0 ? list : undefined;
	return (
		<>
			<Pick label="Event type" value={event.type} options={TYPES} off={off} set={(type) => set({ type })} />
			{event.type !== "session_start" && (
				<Text
					label="Event name"
					width={190}
					placeholder={
						event.type === "error" ? "Any message, or a prefix ending in *" : "Any name, or a prefix like level-*"
					}
					value={event.name}
					off={off}
					list={suggest}
					set={(name) => set({ ...event, name: name || undefined })}
				/>
			)}
			{suggest && (
				<datalist id={suggest}>
					{names.map((n) => (
						<option key={n} value={n} />
					))}
				</datalist>
			)}
			{statuses && (
				<Pick
					label="Status"
					value={event.status ?? ""}
					options={[["", "any status"], ...statuses.map((s): [string, string] => [s, s])]}
					off={off}
					set={(status) => set({ ...event, status: status || undefined })}
				/>
			)}
		</>
	);
}

function RuleRow({
	rule,
	n,
	set,
	remove,
	off,
}: {
	rule: Rule;
	n: number;
	set: (r: Rule) => void;
	remove: () => void;
	off: boolean;
}) {
	let fields: ComponentChildren = null,
		hint = "";
	switch (rule.kind) {
		case "attr":
			fields = (
				<>
					<Pick
						label="Attribute"
						value={rule.attr}
						options={[
							["platform", "platform"],
							["runtime", "runtime"],
							["version", "version"],
							["country", "country"],
							["source", "source"],
						]}
						off={off}
						set={(attr) => set({ ...rule, attr })}
					/>
					<Pick
						label="Operator"
						value={rule.op}
						options={[
							["is", "is"],
							["is_not", "is not"],
						]}
						off={off}
						set={(op) => set({ ...rule, op })}
					/>
					<Text
						label="Values"
						width={200}
						placeholder="windows, linux"
						value={rule.values.join(", ")}
						off={off}
						set={(v) =>
							set({
								...rule,
								values: v
									.split(",")
									.map((x) => x.trim())
									.filter(Boolean),
							})
						}
					/>
				</>
			);
			break;
		case "first_seen":
			hint = WITHIN;
			fields = (
				<>
					<Text
						label="Within days"
						type="number"
						width={90}
						value={rule.within_days}
						off={off}
						set={(v) => set({ ...rule, within_days: num(v) })}
					/>
					<Text
						label="First seen from"
						type="date"
						width={150}
						value={rule.from}
						off={off}
						set={(v) => set({ ...rule, from: v || undefined })}
					/>
					<Text
						label="First seen to"
						type="date"
						width={150}
						value={rule.to}
						off={off}
						set={(v) => set({ ...rule, to: v || undefined })}
					/>
				</>
			);
			break;
		case "did":
			hint = LOOKBACK;
			fields = (
				<>
					<EventPick event={rule.event} off={off} set={(event) => set({ ...rule, event })} />
					<Text
						label="At least"
						type="number"
						width={80}
						value={rule.min}
						off={off}
						set={(v) => set({ ...rule, min: num(v) })}
					/>
					<Text
						label="At most"
						type="number"
						width={80}
						value={rule.max}
						off={off}
						set={(v) => set({ ...rule, max: num(v) })}
					/>
					<Text
						label="Within days"
						type="number"
						width={90}
						value={rule.within_days}
						off={off}
						set={(v) => set({ ...rule, within_days: num(v) })}
					/>
				</>
			);
			break;
		case "did_not":
			hint = LOOKBACK;
			fields = (
				<>
					<EventPick event={rule.event} off={off} set={(event) => set({ ...rule, event })} />
					<Text
						label="Within days"
						type="number"
						width={90}
						value={rule.within_days}
						off={off}
						set={(v) => set({ ...rule, within_days: num(v) })}
					/>
				</>
			);
			break;
		case "spent":
			hint = `Counts purchases in the ${BEFORE}. ${UNCONVERTED}`;
			fields = (
				<>
					<Pick
						label="Comparison"
						value={rule.op}
						options={[
							[">=", "at least"],
							["<", "less than"],
						]}
						off={off}
						set={(op) => set({ ...rule, op })}
					/>
					<Text
						label="Amount"
						type="number"
						width={90}
						value={rule.amount}
						off={off}
						set={(v) => set({ ...rule, amount: Number(v) })}
					/>
					<Text
						label="Currency"
						width={90}
						placeholder="any currency"
						value={rule.currency}
						off={off}
						set={(v) => set({ ...rule, currency: v.trim().toUpperCase() || undefined })}
					/>
				</>
			);
			break;
		case "played":
			hint = `Adds up a player's sessions in the ${BEFORE}, each from its start to its end or last error.`;
			fields = (
				<>
					<Pick
						label="Comparison"
						value={rule.op}
						options={[
							[">=", "at least"],
							["<", "less than"],
						]}
						off={off}
						set={(op) => set({ ...rule, op })}
					/>
					<Text
						label="Seconds"
						type="number"
						width={90}
						value={rule.seconds}
						off={off}
						set={(v) => set({ ...rule, seconds: Number(v) })}
					/>
					<span class="muted">seconds</span>
				</>
			);
			break;
		case "field":
			hint = `Looks at the ${BEFORE}. A value of digits is compared as a number; > and < match only fields that hold numbers.`;
			fields = (
				<>
					<EventPick event={rule.event} off={off} set={(event) => set({ ...rule, event })} />
					<Text label="Field" width={120} value={rule.field} off={off} set={(field) => set({ ...rule, field })} />
					<Pick
						label="Comparison"
						value={rule.op}
						options={[
							["=", "="],
							["!=", "≠"],
							[">", ">"],
							["<", "<"],
						]}
						off={off}
						set={(op) => set({ ...rule, op })}
					/>
					<Text
						label="Value"
						width={120}
						value={rule.value}
						off={off}
						set={(v) => set({ ...rule, value: /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v })}
					/>
				</>
			);
	}
	return (
		<fieldset class="rule" aria-label={`Rule ${n}`}>
			<Pick label="Kind" value={rule.kind} options={KINDS} off={off} set={(kind) => set(FRESH[kind])} />
			{fields}
			{!off && (
				<button type="button" class="tool" title="Remove rule" onClick={remove}>
					<Icon name="x" />
				</button>
			)}
			{hint && <small class="muted">{hint}</small>}
		</fieldset>
	);
}

// The Worker's count for the rules on screen: a saved segment by id until it is edited, then the rules themselves.
function Count({ gameId, draft }: { gameId: string; draft: Draft }) {
	const path =
		draft.id && !draft.edited
			? `/games/${gameId}/segment-count?segment=${encodeURIComponent(draft.id)}`
			: `/games/${gameId}/segment-count?seg=${encodeURIComponent(JSON.stringify(draft.def))}`;
	// Typing changes the rules at every key: ask once it pauses.
	const [asked, setAsked] = useState(path);
	useEffect(() => {
		const t = setTimeout(() => setAsked(path), 250);
		return () => clearTimeout(t);
	}, [path]);
	const { data, error, stale } = useApi<{ installs: number }>(asked);
	return (
		<p class={`segcount${stale ? " stale" : ""}`} aria-live="polite">
			{error
				? `Can't count these rules: ${error}`
				: data
					? `${fmt(data.installs, "count")} players played in the last 30 days and match.`
					: "Counting…"}
		</p>
	);
}

export function SegmentsPage() {
	const { game, me, viewer, segments, reloadSegments, reloadDashboards } = useApp();
	const edit = !viewer && !!me && can(principal(me), "analyse", game?.id);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [gone, setGone] = useState<string | null>(null);
	const { busy, error: problem, setError: setProblem, run } = useChange();
	// Shows the first saved segment until another is picked or a new one started.
	useEffect(() => {
		if (draft) return;
		const first = segments.find((s) => s.id !== gone);
		if (first) setDraft(draftOf(first));
	}, [segments, draft, gone]);
	if (!game) return null;

	const change = (d: Partial<Draft>) => draft && setDraft({ ...draft, ...d, edited: true });
	const setRules = (rules: Rule[]) => draft && change({ def: { ...draft.def, rules } });
	const save = async () => {
		if (!draft) return;
		let id = draft.id ?? slug(draft.name);
		for (let k = 2; !draft.id && segments.some((s) => s.id === id); k++) id = `${slug(draft.name).slice(0, 36)}_${k}`;
		await run(async () => {
			await api(`/games/${game.id}/segments/${id}`, { method: "PUT", body: { name: draft.name, def: draft.def } });
			setDraft({ ...draft, id, edited: false });
			reloadSegments();
		});
	};
	const remove = async () => {
		if (!draft?.id || !confirm(`Delete the segment “${draft.name}”? Charts that use it will show all players.`)) return;
		await api(`/games/${game.id}/segments/${draft.id}`, { method: "DELETE" });
		setGone(draft.id);
		setDraft(null);
		reloadSegments();
		reloadDashboards(); // their widgets learn the segment is gone
	};

	return (
		<>
			<div class="head">
				<div>
					<h1>Segments</h1>
					<p class="sub">
						A segment picks players by rules. Pick one in the filter bar to narrow every chart to it, or compare up to
						four side by side.
					</p>
				</div>
				<div class="actions">
					{edit && (
						<button
							type="button"
							class="btn"
							onClick={() => {
								setProblem("");
								setDraft({ id: null, name: "", def: { match: "all", rules: [FRESH.attr] }, edited: true });
							}}
						>
							<Icon name="plus" />
							New segment
						</button>
					)}
				</div>
			</div>
			{!draft ? (
				<div class="panel stack">
					<h2>No saved segments yet</h2>
					<p>
						Payers on Windows, players who finished the tutorial this week, players who never saw an ad: a segment
						narrows every chart to the players its rules pick.
					</p>
					{edit && (
						<>
							<p>Bots and failed starts are gone within a second. Leave them out with players who stayed a little.</p>
							<button type="button" class="btn" onClick={() => setDraft(STAYED)}>
								Start with players who stayed 10 seconds
							</button>
						</>
					)}
				</div>
			) : (
				<div class="segpage">
					<nav class="seglist" aria-label="Saved segments">
						{segments
							.filter((s) => s.id !== gone)
							.map((s) => (
								<button
									type="button"
									key={s.id}
									class="nav"
									aria-current={draft.id === s.id ? "page" : undefined}
									onClick={() => setDraft(draftOf(s))}
								>
									<Icon name="people" />
									{s.name}
								</button>
							))}
					</nav>
					<div class="panel">
						<label class="field">
							<span>Name</span>
							<input
								class="input"
								aria-label="Segment name"
								value={draft.name}
								disabled={!edit}
								onInput={(e) => change({ name: e.currentTarget.value })}
							/>
						</label>
						<div class="rules">
							<Pick
								label="Match"
								value={draft.def.match}
								options={[
									["all", "Players who match every rule"],
									["any", "Players who match any rule"],
								]}
								off={!edit}
								set={(match) => change({ def: { ...draft.def, match } })}
							/>
							{draft.def.rules.map((r, i) => (
								<RuleRow
									key={i} // rules have no id: a row is its place in the list
									rule={r}
									n={i + 1}
									off={!edit}
									set={(next) => setRules(draft.def.rules.map((x, k) => (k === i ? next : x)))}
									remove={() => setRules(draft.def.rules.filter((_, k) => k !== i))}
								/>
							))}
							{edit && draft.def.rules.length < 10 && (
								<button type="button" class="btn quiet" onClick={() => setRules([...draft.def.rules, FRESH.attr])}>
									<Icon name="plus" />
									Add a rule
								</button>
							)}
						</div>
						<Count gameId={game.id} draft={draft} />
						{problem && <p class="err">{problem}</p>}
						{edit && (
							<div class="row">
								<button type="button" class="btn primary" disabled={busy || !draft.name.trim()} onClick={save}>
									Save segment
								</button>
								{draft.id && (
									<button type="button" class="btn quiet danger" onClick={remove}>
										Delete
									</button>
								)}
							</div>
						)}
					</div>
				</div>
			)}
		</>
	);
}

// The Alerts page: a game's alerts, each with its state (ok, firing or muted) and what its last check saw, and a form
// that adds or edits one, showing only the fields its kind needs. The Worker checks every rule (src/alerts.ts) and
// says what to change, so the form only shapes what it sends.
import type { TargetedEvent } from "preact";
import { useState } from "preact/hooks";
import { type AlertRule, alertable, MAX_ALERT_CHANNELS, METRIC, METRICS } from "../../src/catalogue.ts";
import { api, useApi, useApp } from "./lib.ts";
import { useChange } from "./team.tsx";

type Kind = AlertRule["kind"];
type Alert = {
	id: string;
	name: string;
	rule: AlertRule;
	channels: string[];
	state: "ok" | "firing";
	since: number | null;
	muted_until: number | null;
	last_checked: number | null;
	last_sentence: string | null;
};
type ChannelItem = { id: string; name: string; kind: string };
type Seen = { firing: boolean; value: number | null; sentence: string; url: string };

const KINDS: [Kind, string][] = [
	["threshold", "A metric above or below a value"],
	["change", "A metric changed by a percentage"],
	["anomaly", "A metric unusual for the day"],
	["quiet", "The game stopped sending events"],
	["refusals", "Batches refused"],
	["new_error", "A new error"],
	["regressed_error", "A resolved error came back"],
	["experiment", "An experiment has an answer"],
];

// The form's fields, as typed. Numbers stay text until sent.
type Draft = {
	id: string | null;
	name: string;
	kind: Kind;
	metric: string;
	segment: string;
	window: string;
	op: ">" | "<";
	value: string;
	pct: string;
	sd: string;
	hours: string;
	min: string;
	channels: string[];
};
const EMPTY: Draft = {
	id: null,
	name: "",
	kind: "threshold",
	metric: "dau",
	segment: "",
	window: "24h",
	op: "<",
	value: "",
	pct: "20",
	sd: "3",
	hours: "6",
	min: "10",
	channels: [],
};

function draftOf(a: Alert): Draft {
	const r = a.rule;
	return {
		...EMPTY,
		id: a.id,
		name: a.name,
		kind: r.kind,
		channels: a.channels,
		...("metric" in r ? { metric: r.metric, segment: r.segment ?? "" } : {}),
		...("window" in r ? { window: r.window } : {}),
		...(r.kind === "threshold" ? { op: r.op, value: String(r.value) } : {}),
		...(r.kind === "change" ? { pct: String(r.pct) } : {}),
		...(r.kind === "anomaly" ? { sd: String(r.sd) } : {}),
		...(r.kind === "quiet" ? { hours: String(r.hours) } : {}),
		...(r.kind === "refusals" ? { min: String(r.min) } : {}),
	};
}

// What the form sends as the rule. An empty number is sent as text, so the Worker says what it needs.
function ruleOf(d: Draft): Record<string, unknown> {
	const n = (v: string) => (v.trim() === "" ? v : Number(v));
	const metric = { metric: d.metric, ...(d.segment ? { segment: d.segment } : {}) };
	switch (d.kind) {
		case "threshold":
			return { kind: d.kind, ...metric, window: d.window, op: d.op, value: n(d.value) };
		case "change":
			return { kind: d.kind, ...metric, window: d.window === "7d" ? "7d" : "24h", pct: n(d.pct) };
		case "anomaly":
			return { kind: d.kind, ...metric, sd: n(d.sd) };
		case "quiet":
			return { kind: d.kind, hours: n(d.hours) };
		case "refusals":
			return { kind: d.kind, min: n(d.min) };
		default:
			return { kind: d.kind };
	}
}

/** The rule in a few words, for the list. */
function described(r: AlertRule): string {
	const title = (id: string) => METRIC[id]?.title ?? id;
	switch (r.kind) {
		case "threshold":
			return `${title(r.metric)} over ${r.window} ${r.op === ">" ? "above" : "below"} ${r.value}`;
		case "change":
			return `${title(r.metric)} worse by ${r.pct}% over ${r.window}`;
		case "anomaly":
			return `${title(r.metric)} beyond ${r.sd} standard deviations`;
		case "quiet":
			return `No events for ${r.hours} hours`;
		case "refusals":
			return `${r.min} or more batches refused in an hour`;
		default:
			return KINDS.find(([k]) => k === r.kind)?.[1] ?? r.kind;
	}
}

function AlertForm({
	draft,
	setDraft,
	channels,
	save,
}: {
	draft: Draft;
	setDraft: (d: Draft) => void;
	channels: ChannelItem[];
	save: () => Promise<void>;
}) {
	const { segments } = useApp();
	const change = useChange();
	const set = (d: Partial<Draft>) => setDraft({ ...draft, ...d });
	const metricRule = draft.kind === "threshold" || draft.kind === "change" || draft.kind === "anomaly";
	const hourly = draft.kind === "threshold" && draft.window === "1h";
	const windows = draft.kind === "threshold" ? ["1h", "24h", "7d"] : ["24h", "7d"];
	// A number field's attributes: its value in the draft, and whole numbers only where step is 1.
	const number = (key: "value" | "pct" | "sd" | "hours" | "min", step = "any") => ({
		step,
		required: true,
		value: draft[key],
		onInput: (e: TargetedEvent<HTMLInputElement>) => set({ [key]: e.currentTarget.value }),
	});
	return (
		<form
			class="stack"
			onSubmit={(e) => {
				e.preventDefault();
				void change.run(async () => {
					await save();
				});
			}}
		>
			<div class="row">
				<label class="field">
					<span>Name</span>
					<input
						class="input"
						required
						maxLength={80}
						value={draft.name}
						onInput={(e) => set({ name: e.currentTarget.value })}
					/>
				</label>
				<label class="field">
					<span>Kind</span>
					<select class="input" value={draft.kind} onChange={(e) => set({ kind: e.currentTarget.value as Kind })}>
						{KINDS.map(([k, label]) => (
							<option key={k} value={k}>
								{label}
							</option>
						))}
					</select>
				</label>
			</div>
			{metricRule && (
				<div class="row">
					<label class="field">
						<span>Metric</span>
						<select class="input" value={draft.metric} onChange={(e) => set({ metric: e.currentTarget.value })}>
							{METRICS.filter((m) => alertable(m, hourly)).map((m) => (
								<option key={m.id} value={m.id}>
									{m.title}
								</option>
							))}
						</select>
					</label>
					<label class="field">
						<span>Segment</span>
						<select class="input" value={draft.segment} onChange={(e) => set({ segment: e.currentTarget.value })}>
							<option value="">Every install</option>
							{segments.map((s) => (
								<option key={s.id} value={s.id}>
									{s.name}
								</option>
							))}
						</select>
					</label>
				</div>
			)}
			{(draft.kind === "threshold" || draft.kind === "change") && (
				<div class="row">
					<label class="field">
						<span>Window</span>
						<select class="input" value={draft.window} onChange={(e) => set({ window: e.currentTarget.value })}>
							{windows.map((w) => (
								<option key={w} value={w}>
									{w === "1h" ? "The last hour" : w === "24h" ? "Yesterday" : "The last 7 days"}
								</option>
							))}
						</select>
					</label>
					{draft.kind === "threshold" ? (
						<>
							<label class="field">
								<span>Fires when</span>
								<select
									class="input"
									value={draft.op}
									onChange={(e) => set({ op: e.currentTarget.value === ">" ? ">" : "<" })}
								>
									<option value="<">Below</option>
									<option value=">">Above</option>
								</select>
							</label>
							<label class="field">
								<span>Value</span>
								<input class="input" type="number" {...number("value")} />
							</label>
						</>
					) : (
						<label class="field">
							<span>Worse by (%)</span>
							<input class="input" type="number" {...number("pct")} />
						</label>
					)}
				</div>
			)}
			{draft.kind === "anomaly" && (
				<label class="field">
					<span>Standard deviations from the usual</span>
					<input class="input" type="number" {...number("sd")} />
				</label>
			)}
			{draft.kind === "quiet" && (
				<label class="field">
					<span>Hours without events</span>
					<input class="input" type="number" {...number("hours", "1")} />
				</label>
			)}
			{draft.kind === "refusals" && (
				<label class="field">
					<span>Refused batches in an hour</span>
					<input class="input" type="number" {...number("min", "1")} />
				</label>
			)}
			<fieldset class="access-games">
				<legend>Send to (up to {MAX_ALERT_CHANNELS})</legend>
				{!channels.length && <p class="muted">No channels yet: Settings adds them.</p>}
				{channels.map((c) => {
					const on = draft.channels.includes(c.id);
					return (
						<label key={c.id}>
							<input
								type="checkbox"
								checked={on}
								disabled={!on && draft.channels.length >= MAX_ALERT_CHANNELS}
								onChange={(e) =>
									set({
										channels: e.currentTarget.checked
											? [...draft.channels, c.id]
											: draft.channels.filter((id) => id !== c.id),
									})
								}
							/>{" "}
							{c.name} <span class="muted">{c.kind}</span>
						</label>
					);
				})}
			</fieldset>
			<div class="row">
				<button class="btn primary" type="submit" disabled={change.busy}>
					{draft.id ? "Save alert" : "Add alert"}
				</button>
				{draft.id && (
					<button class="btn" type="button" onClick={() => setDraft(EMPTY)}>
						Cancel
					</button>
				)}
			</div>
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
		</form>
	);
}

function AlertRow({
	alert,
	path,
	channels,
	edit,
	reload,
}: {
	alert: Alert;
	path: string;
	channels: ChannelItem[];
	edit: () => void;
	reload: () => void;
}) {
	const [confirming, setConfirming] = useState(false);
	const [seen, setSeen] = useState<Seen | null>(null);
	const change = useChange();
	const muted = alert.muted_until !== null && alert.muted_until > Date.now();
	const names = alert.channels.map((id) => channels.find((c) => c.id === id)?.name ?? "a deleted channel");
	const act = (fn: () => Promise<void>) => () => change.run(fn);
	const mute = (hours: number) =>
		act(async () => {
			await api(`${path}/${alert.id}/mute`, { method: "POST", body: { hours } });
			reload();
		});
	return (
		<article class="stack channel">
			<h3>
				{alert.name}{" "}
				<span class={`pill${alert.state === "firing" ? " live" : ""}${muted ? " off" : ""}`}>
					{muted
						? `Muted until ${new Date(alert.muted_until ?? 0).toLocaleString()}`
						: alert.state === "firing"
							? "Firing"
							: "OK"}
				</span>
			</h3>
			<p class="muted">
				{described(alert.rule)} · {names.length ? names.join(", ") : "no channels"}
			</p>
			{seen ? (
				<p role="status">{seen.sentence}</p>
			) : (
				alert.last_sentence && (
					<p>
						{alert.last_sentence}
						{alert.last_checked !== null && (
							<span class="muted"> Checked {new Date(alert.last_checked).toLocaleString()}.</span>
						)}
					</p>
				)
			)}
			{confirming ? (
				<div class="row">
					<span>Delete {alert.name}?</span>
					<button
						class="btn danger"
						type="button"
						disabled={change.busy}
						onClick={act(async () => {
							await api(`${path}/${alert.id}`, { method: "DELETE" });
							reload();
						})}
					>
						Confirm delete
					</button>
					<button class="btn" type="button" disabled={change.busy} onClick={() => setConfirming(false)}>
						Cancel
					</button>
				</div>
			) : (
				<div class="row">
					<button
						class="btn"
						type="button"
						disabled={change.busy}
						onClick={act(async () => {
							setSeen(await api<Seen>(`${path}/${alert.id}/check`, { method: "POST" }));
						})}
					>
						Check now
					</button>
					<button class="btn" type="button" onClick={edit}>
						Edit
					</button>
					<button class="btn" type="button" disabled={change.busy} onClick={mute(muted ? 0 : 24)}>
						{muted ? "Unmute" : "Mute for 24 h"}
					</button>
					<button class="btn" type="button" onClick={() => setConfirming(true)}>
						Delete
					</button>
				</div>
			)}
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
		</article>
	);
}

export function AlertsPage() {
	const { game } = useApp();
	const path = game ? `/games/${game.id}/alerts` : null;
	const list = useApi<{ alerts: Alert[]; channels: ChannelItem[] }>(path);
	const [draft, setDraft] = useState<Draft>(EMPTY);
	if (!game || !path) return null;
	const channels = list.data?.channels ?? [];
	const save = async () => {
		const body = { name: draft.name, rule: ruleOf(draft), channels: draft.channels };
		await api(draft.id ? `${path}/${draft.id}` : path, { method: draft.id ? "PUT" : "POST", body });
		setDraft(EMPTY);
		list.reload();
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>Alerts</h1>
					<p class="sub">
						Checked every 5 minutes (the last hour, a quiet game, refused batches) or each day from 01:00 UTC. A channel
						hears when an alert starts firing, every 24 hours while it fires, and when it is back to normal.
					</p>
				</div>
			</div>
			<div class="stack">
				<section class="panel stack settings-card">
					<h2>{draft.id ? `Edit ${draft.name || "alert"}` : "New alert"}</h2>
					<AlertForm draft={draft} setDraft={setDraft} channels={channels} save={save} />
				</section>
				<section class="panel stack settings-card alert-list">
					<h2>This game's alerts</h2>
					{list.error && (
						<p class="err" role="alert">
							{list.error}
						</p>
					)}
					{list.loading && !list.data && <p role="status">Loading alerts…</p>}
					{list.data?.alerts.length === 0 && <p>No alerts yet.</p>}
					{list.data?.alerts.map((a) => (
						<AlertRow
							key={a.id}
							alert={a}
							path={path}
							channels={channels}
							edit={() => setDraft(draftOf(a))}
							reload={list.reload}
						/>
					))}
				</section>
			</div>
		</>
	);
}

// The Reports page: a game's scheduled reports (in the game's navigation), or the portfolio's (from the Portfolio page,
// for members with access to every game). Each report lists its schedule, channels and last send; a form adds or edits
// one; Preview shows the email as it would go out now, in a sandboxed frame where nothing in it runs; Send now sends it.
// The Worker checks everything (src/reports.ts) and says what to change, so the form only shapes what it sends.
import { useState } from "preact/hooks";
import { type ChannelItem, ChannelPicker, SegmentField } from "./alerts.tsx";
import { api, useApi, useApp } from "./lib.ts";
import { PRESETS } from "./presets.ts";
import {
	type Draft,
	describeSchedule,
	draftOf,
	EMPTY,
	hh,
	type Report,
	reportBody,
	SECTIONS,
	WEEKDAYS,
} from "./report-draft.ts";
import { Confirm, useChange } from "./team.tsx";

type Preview = { subject: string; html: string; text: string };
type Sent = { ok: boolean; deliveries: { id: string; ok: boolean; error?: string }[] };

function ReportForm({
	draft,
	setDraft,
	channels,
	portfolio,
	save,
}: {
	draft: Draft;
	setDraft: (d: Draft) => void;
	channels: ChannelItem[];
	portfolio: boolean;
	save: () => Promise<void>;
}) {
	const { dashboards } = useApp();
	const change = useChange();
	const set = (d: Partial<Draft>) => setDraft({ ...draft, ...d });
	const sections = portfolio ? SECTIONS.slice(0, 2) : SECTIONS;
	return (
		<form
			class="stack"
			onSubmit={(e) => {
				e.preventDefault();
				void change.run(save);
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
					<span>Every</span>
					<select
						class="input"
						value={draft.every}
						onChange={(e) => {
							const v = e.currentTarget.value;
							set({ every: v === "day" || v === "month" ? v : "week" });
						}}
					>
						<option value="day">Day</option>
						<option value="week">Week</option>
						<option value="month">Month</option>
					</select>
				</label>
				{draft.every === "week" && (
					<label class="field">
						<span>On</span>
						<select
							class="input"
							value={String(draft.weekday)}
							onChange={(e) => set({ weekday: Number(e.currentTarget.value) })}
						>
							{WEEKDAYS.map(([d, label]) => (
								<option key={d} value={String(d)}>
									{label}
								</option>
							))}
						</select>
					</label>
				)}
				{draft.every === "month" && (
					<label class="field">
						<span>On day</span>
						<select
							class="input"
							value={String(draft.monthday)}
							onChange={(e) => set({ monthday: Number(e.currentTarget.value) })}
						>
							{Array.from({ length: 28 }, (_, i) => (
								<option key={i} value={String(i + 1)}>
									{i + 1}
								</option>
							))}
						</select>
					</label>
				)}
				<label class="field">
					<span>At (UTC)</span>
					<select
						class="input"
						value={String(draft.hour)}
						onChange={(e) => set({ hour: Number(e.currentTarget.value) })}
					>
						{Array.from({ length: 24 }, (_, h) => (
							<option key={h} value={String(h)}>
								{hh(h)}
							</option>
						))}
					</select>
				</label>
			</div>
			<fieldset class="access-games">
				<legend>What it holds</legend>
				{sections.map(([key, label]) => (
					<label key={key}>
						<input type="checkbox" checked={draft[key]} onChange={(e) => set({ [key]: e.currentTarget.checked })} />{" "}
						{label}
					</label>
				))}
				{portfolio && (
					<p class="muted">Each game you can see when it is sent, the first 10 by name, with its top finding.</p>
				)}
			</fieldset>
			{!portfolio && (
				<div class="row">
					<label class="field">
						<span>Its link opens</span>
						<select class="input" value={draft.dashboard} onChange={(e) => set({ dashboard: e.currentTarget.value })}>
							<option value="">The Overview</option>
							{[...PRESETS, ...dashboards].map((d) => (
								<option key={d.id} value={d.id}>
									{d.name}
								</option>
							))}
						</select>
					</label>
					<SegmentField value={draft.segment} onPick={(segment) => set({ segment })} />
				</div>
			)}
			<ChannelPicker channels={channels} picked={draft.channels} onPick={(picked) => set({ channels: picked })} />
			<div class="row">
				<button class="btn primary" type="submit" disabled={change.busy}>
					{draft.id ? "Save report" : "Add report"}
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

function ReportRow({
	report,
	path,
	channels,
	edit,
	reload,
}: {
	report: Report;
	path: string;
	channels: ChannelItem[];
	edit: () => void;
	reload: () => void;
}) {
	const [preview, setPreview] = useState<Preview | null>(null);
	const [sent, setSent] = useState("");
	const change = useChange();
	const names = report.channels.map((id) => channels.find((c) => c.id === id)?.name ?? "a deleted channel");
	const act = (fn: () => Promise<void>) => () => change.run(fn);
	return (
		<article class="stack channel">
			<h3>{report.name}</h3>
			<p class="muted">
				{describeSchedule(report.schedule)} · {names.length ? names.join(", ") : "no channels"}
			</p>
			{report.last_error ? (
				<p class="err">{report.last_error}</p>
			) : (
				report.last_sent !== null && <p class="muted">Last sent {new Date(report.last_sent).toLocaleString()}.</p>
			)}
			{sent && <p role="status">{sent}</p>}
			<Confirm
				name={report.name}
				change={change}
				run={async () => {
					await api(`${path}/${report.id}`, { method: "DELETE" });
					reload();
				}}
			>
				<button
					class="btn"
					type="button"
					disabled={change.busy}
					onClick={act(async () => {
						setPreview(preview ? null : await api<Preview>(`${path}/${report.id}/preview`));
					})}
				>
					{preview ? "Hide preview" : "Preview"}
				</button>
				<button
					class="btn"
					type="button"
					disabled={change.busy}
					onClick={act(async () => {
						const r = await api<Sent>(`${path}/${report.id}/send`, { method: "POST" });
						const failed = r.deliveries.filter((d) => !d.ok);
						setSent(
							!r.deliveries.length
								? "Nothing sent: the report has no channel."
								: failed.length
									? `${failed.length} of ${r.deliveries.length} channels failed: ${failed.map((d) => d.error ?? "").join(" ")} Settings shows each channel's fix.`
									: `Sent to ${r.deliveries.length} channel${r.deliveries.length === 1 ? "" : "s"}.`,
						);
						reload();
					})}
				>
					Send now
				</button>
				<button class="btn" type="button" onClick={edit}>
					Edit
				</button>
			</Confirm>
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
			{preview && (
				<div class="stack">
					<p class="muted">Subject: {preview.subject}</p>
					{/* sandbox="" with srcdoc: the email is shown as it is, and nothing in it runs or loads. */}
					<iframe class="report-preview" title={`Preview of ${report.name}`} sandbox="" srcdoc={preview.html} />
				</div>
			)}
		</article>
	);
}

/** A game's reports, or with `portfolio` the reports over every game. */
export function ReportsPage({ portfolio = false }: { portfolio?: boolean }) {
	const { game } = useApp();
	const path = portfolio ? "/reports" : game ? `/games/${game.id}/reports` : null;
	const list = useApi<{ reports: Report[]; channels: ChannelItem[] }>(path);
	const [draft, setDraft] = useState<Draft>(EMPTY);
	if (!path) return null;
	const channels = list.data?.channels ?? [];
	const save = async () => {
		const body = reportBody(draft, portfolio);
		await api(draft.id ? `${path}/${draft.id}` : path, { method: draft.id ? "PUT" : "POST", body });
		setDraft(EMPTY);
		list.reload();
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>{portfolio ? "Portfolio reports" : "Reports"}</h1>
					<p class="sub">
						{portfolio
							? "Every game's headline figures in one message, sent on a schedule."
							: "This game's figures, findings, experiments and errors, sent on a schedule."}{" "}
						A report shows what the person who set it up can see when it is sent; editing one makes it yours. At most 20
						reports in all.
					</p>
				</div>
			</div>
			<div class="stack">
				<section class="panel stack settings-card">
					<h2>{draft.id ? `Edit ${draft.name || "report"}` : "New report"}</h2>
					<ReportForm draft={draft} setDraft={setDraft} channels={channels} portfolio={portfolio} save={save} />
				</section>
				<section class="panel stack settings-card report-list">
					<h2>{portfolio ? "Portfolio reports" : "This game's reports"}</h2>
					{list.error && (
						<p class="err" role="alert">
							{list.error}
						</p>
					)}
					{list.loading && !list.data && <p role="status">Loading reports…</p>}
					{list.data?.reports.length === 0 && <p>No reports yet.</p>}
					{list.data?.reports.map((r) => (
						<ReportRow
							key={r.id}
							report={r}
							path={path}
							channels={channels}
							edit={() => setDraft(draftOf(r))}
							reload={list.reload}
						/>
					))}
				</section>
			</div>
		</>
	);
}

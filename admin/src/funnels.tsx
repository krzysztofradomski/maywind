// The Funnels page: a game's saved funnels, a builder for one, and its result. A funnel is events installs do in
// order (a custom event, a stage, a purchase...), each within a window of hours from the first. The result shows step
// by step how many installs got there, their share of the first step's and of the step before's, and the median time
// from the step before: for all installs, or per platform, runtime, version or country.
// The result is the Worker's answer for the saved funnel, so it is shown only once the steps on screen are saved.
import { useEffect, useState } from "preact/hooks";
import { DIM_LABEL, SEGMENTS } from "../../src/catalogue.ts";
import type { FunnelDef, Matcher } from "../../src/segments.ts";
import { DataTable } from "./charts.tsx";
import { api, can, entityColor, fmt, type Game, principal, query, type SavedFunnel, useApi, useApp } from "./lib.ts";
import { FilterBar } from "./pages.tsx";
import { EventPick, Pick, slug, Text } from "./segments.tsx";
import { Icon } from "./widgets.tsx";

const MIN_STEPS = 2;
const MAX_STEPS = 10;
const FRESH: FunnelDef = { steps: [{ type: "design" }, { type: "design" }], window_hours: 24 };

type Breakdown = "" | (typeof SEGMENTS)[number];
type Row = Record<string, string | number | null>;
type Result = {
	columns: { key: string; title: string; unit?: "text" | "count" | "percent" | "seconds" }[];
	rows: Row[];
	note?: string;
};

type Draft = { id: string | null; name: string; def: FunnelDef; edited: boolean };
const draftOf = (f: SavedFunnel): Draft => ({ id: f.id, name: f.name, def: f.def, edited: false });

// The game's own names for a step's type, offered as it is typed.
const namesFor = (game: Game, type: Matcher["type"]) =>
	type === "design"
		? game.meta.events
		: type === "progress"
			? game.meta.stages
			: type === "resource"
				? game.meta.currencies
				: [];

function Bars({ rows, dim }: { rows: Row[]; dim: Breakdown }) {
	// One set of bars per group, in the order the Worker gives (most installs at the first step first).
	const groups = new Map<string, Row[]>();
	for (const r of rows) {
		const k = dim ? String(r[dim]) : "all";
		groups.set(k, [...(groups.get(k) ?? []), r]);
	}
	if (!groups.size) return <div class="empty">No installs did the first step in this period.</div>;
	return (
		<>
			{[...groups].map(([k, steps]) => (
				<section class="fgroup" key={k}>
					{dim && <h3>{k}</h3>}
					<ol class="fbars">
						{steps.map((r, i) => (
							// a step is its place in the funnel
							<li key={i}>
								<span class="fstep">{String(r.step)}</span>{" "}
								<span class="fbar" aria-hidden="true">
									<i
										style={{
											width: `${Math.max(0, Math.min(100, Number(r.of_first) || 0))}%`,
											background: entityColor(dim, k) ?? "var(--wind)",
										}}
									/>
								</span>{" "}
								<span class="fnums">
									<b>{fmt(r.installs as number, "count")} installs</b>
									{i > 0 && (
										<>
											{" "}
											· {fmt(r.of_first as number | null, "percent")} converted ·{" "}
											{fmt(r.of_previous as number | null, "percent")} from previous step · median{" "}
											{fmt(r.median_seconds as number | null, "seconds")} from previous step
										</>
									)}
								</span>
							</li>
						))}
					</ol>
				</section>
			))}
		</>
	);
}

function FunnelResult({ gameId, id }: { gameId: string; id: string }) {
	const { filters } = useApp();
	const [dim, setDim] = useState<Breakdown>("");
	const [table, setTable] = useState(false);
	const { data, error, stale } = useApi<Result>(
		`/games/${gameId}/metrics/custom_funnel?${query(filters, { funnel: id, dim: dim || undefined })}`,
	);
	return (
		<div class={`funnelresult${stale ? " stale" : ""}`}>
			<div class="row">
				<Pick
					label="Breakdown"
					value={dim}
					options={[
						["", "All installs"],
						...SEGMENTS.map((d): [Breakdown, string] => [d, `By ${DIM_LABEL[d].toLowerCase()}`]),
					]}
					off={false}
					set={setDim}
				/>
				<button type="button" class="btn quiet" onClick={() => setTable(!table)}>
					<Icon name={table ? "chart" : "table"} />
					{table ? "Show as bars" : "Show as a table"}
				</button>
			</div>
			{error ? (
				<p class="err">{error}</p>
			) : !data ? (
				<p class="muted">Counting…</p>
			) : table ? (
				<DataTable columns={data.columns} rows={data.rows} />
			) : (
				<Bars rows={data.rows} dim={dim} />
			)}
			{data?.note && <p class="muted">{data.note}</p>}
		</div>
	);
}

export function FunnelsPage() {
	const { game, me, viewer } = useApp();
	const list = useApi<{ funnels: SavedFunnel[] }>(game && `/games/${game.id}/funnels`);
	const funnels = list.data?.funnels ?? [];
	const edit = !viewer && !!me && can(principal(me), "analyse", game?.id);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [gone, setGone] = useState<string | null>(null);
	const [problem, setProblem] = useState("");
	const [busy, setBusy] = useState(false);
	// Shows the first saved funnel until another is picked or a new one started.
	useEffect(() => {
		if (draft) return;
		const first = funnels.find((f) => f.id !== gone);
		if (first) setDraft(draftOf(first));
	}, [funnels, draft, gone]);
	if (!game) return null;

	const change = (d: Partial<Draft>) => draft && setDraft({ ...draft, ...d, edited: true });
	const setSteps = (steps: Matcher[]) => draft && change({ def: { ...draft.def, steps } });
	const save = async () => {
		if (!draft) return;
		let id = draft.id ?? slug(draft.name, "funnel");
		for (let k = 2; !draft.id && funnels.some((f) => f.id === id); k++)
			id = `${slug(draft.name, "funnel").slice(0, 36)}_${k}`;
		setBusy(true);
		setProblem("");
		try {
			await api(`/games/${game.id}/funnels/${id}`, { method: "PUT", body: { name: draft.name, def: draft.def } });
			setDraft({ ...draft, id, edited: false });
			list.reload();
		} catch (e) {
			setProblem((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	const remove = async () => {
		if (!draft?.id || !confirm(`Delete the funnel “${draft.name}”?`)) return;
		await api(`/games/${game.id}/funnels/${draft.id}`, { method: "DELETE" });
		setGone(draft.id);
		setDraft(null);
		list.reload();
	};

	return (
		<>
			<div class="head">
				<div>
					<h1>Funnels</h1>
					<p class="sub">
						A funnel follows installs through events in order, such as finishing the tutorial, opening the shop and
						buying, and shows where they drop out and how long each step takes.
					</p>
				</div>
				<div class="actions">
					{edit && (
						<button
							type="button"
							class="btn"
							onClick={() => {
								setProblem("");
								setDraft({ id: null, name: "", def: FRESH, edited: true });
							}}
						>
							<Icon name="plus" />
							New funnel
						</button>
					)}
				</div>
			</div>
			<FilterBar compare={false} />
			{!draft ? (
				<div class="panel">
					<h2>No saved funnels yet</h2>
					<p>
						Tutorial, then the shop, then a purchase: a funnel counts the installs that got to each step in order,
						within a time window from the first.
					</p>
				</div>
			) : (
				<div class="segpage">
					<nav class="seglist" aria-label="Saved funnels">
						{funnels
							.filter((f) => f.id !== gone)
							.map((f) => (
								<button
									type="button"
									key={f.id}
									class="nav"
									aria-current={draft.id === f.id ? "page" : undefined}
									onClick={() => setDraft(draftOf(f))}
								>
									<Icon name="funnel" />
									{f.name}
								</button>
							))}
					</nav>
					<div class="panel">
						<label class="field">
							<span>Name</span>
							<input
								class="input"
								aria-label="Funnel name"
								value={draft.name}
								disabled={!edit}
								onInput={(e) => change({ name: e.currentTarget.value })}
							/>
						</label>
						<div class="rules">
							{draft.def.steps.map((m, i) => (
								// steps have no id: a row is its place in the funnel
								<fieldset class="rule" aria-label={`Step ${i + 1}`} key={i}>
									<b>{i + 1}.</b>
									<EventPick
										event={m}
										off={!edit}
										names={namesFor(game, m.type)}
										list={`funnel-step-${i + 1}`}
										set={(next) => setSteps(draft.def.steps.map((x, k) => (k === i ? next : x)))}
									/>
									{edit && draft.def.steps.length > MIN_STEPS && (
										<button
											type="button"
											class="tool"
											title="Remove step"
											onClick={() => setSteps(draft.def.steps.filter((_, k) => k !== i))}
										>
											<Icon name="x" />
										</button>
									)}
								</fieldset>
							))}
							{edit && draft.def.steps.length < MAX_STEPS && (
								<button
									type="button"
									class="btn quiet"
									onClick={() => setSteps([...draft.def.steps, { type: "design" }])}
								>
									<Icon name="plus" />
									Add a step
								</button>
							)}
							<div class="row">
								<Text
									label="Window in hours"
									type="number"
									width={90}
									value={draft.def.window_hours}
									off={!edit}
									set={(v) => change({ def: { ...draft.def, window_hours: Number(v) } })}
								/>
								<small class="muted">
									Each step counts only if it came within this many hours (1 to 720) of the install's first time doing
									step 1 in the period; doing step 1 again later doesn't restart the clock.
								</small>
							</div>
						</div>
						{problem && <p class="err">{problem}</p>}
						{edit && (
							<div class="row">
								<button type="button" class="btn primary" disabled={busy || !draft.name.trim()} onClick={save}>
									Save funnel
								</button>
								{draft.id && (
									<button type="button" class="btn quiet danger" onClick={remove}>
										Delete
									</button>
								)}
							</div>
						)}
						{draft.id && !draft.edited ? (
							<FunnelResult gameId={game.id} id={draft.id} />
						) : (
							<p class="muted">
								{draft.id ? "Save the funnel to see its new result." : "Save the funnel to see its result."}
							</p>
						)}
					</div>
				</div>
			)}
		</>
	);
}

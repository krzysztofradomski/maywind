// Explore: ask any metric any question. Pick a metric (grouped as the catalogue groups them, with a search), split it,
// filter it, narrow it to a segment or compare up to four, by the day or the hour, and for the metrics that need one,
// pick a saved funnel or the events retention counts from and back to. The whole question lives in the address
// (#/g/<id>/explore?m=…&dim=…&seg=…), so a reload or a copied link shows the same chart; "Add to dashboard…" keeps it.
// The address can be typed or pasted, so it is read by readExplore, which falls back to defaults for anything odd.
// On the public demo only the charts its canned answers cover are offered (demoCharts), and nothing is saved.
import { useEffect, useRef, useState } from "preact/hooks";
import { DIM_LABEL, type Dim, GROUPS, METRIC, METRICS, type MetricDef } from "../../src/catalogue.ts";
import type { Matcher } from "../../src/segments.ts";
import { DEMO_PERIODS } from "./demo.ts";
import {
	api,
	can,
	copy,
	type Dashboard,
	exploreQuery,
	exploreWidget,
	type Filters,
	type Game,
	principal,
	readExplore,
	type SavedFunnel,
	useApi,
	useApp,
	type WidgetSpec,
} from "./lib.ts";
import { dashboardId, FilterBar } from "./pages.tsx";
import { DEMO_RETENTION, demoCharts, RETENTION_DEFAULT } from "./presets.ts";
import { EventPick, namesFor, Pick, Text } from "./segments.tsx";
import { defaultViz, Icon, VIZ_OPTIONS, Widget, widgetMissing, widgetTitle } from "./widgets.tsx";

const DEMO = demoCharts();

// Whether a question counts retention from and back to the same events as a pair.
const sameEvents = (pair: { start: Matcher; back: Matcher }, spec: WidgetSpec) =>
	JSON.stringify(pair) === JSON.stringify({ start: spec.start, back: spec.back });

// A question the page can show: a breakdown the metric has (on the demo, one it has answers for), and a way of drawing
// it that fits the metric. The demo has no event names or fields to narrow by.
function fit(spec: WidgetSpec, viewer: boolean): WidgetSpec {
	const def = METRIC[spec.metric];
	const { viz, dim, event, field, ...rest } = spec;
	const dims = viewer ? (DEMO.get(def.id) ?? [null]) : null;
	const keptDim = dims ? (dims.includes(dim ?? null) ? dim : dims[0]) : dim;
	// The demo has retention answers for its own pairs of events only; any other pair becomes the first of them.
	const canned =
		viewer && def.needs === "retention" && !DEMO_RETENTION.some((r) => sameEvents(r, spec)) ? DEMO_RETENTION[0] : {};
	return {
		...rest,
		...canned,
		...(keptDim ? { dim: keptDim } : {}),
		...(!viewer && event ? { event } : {}),
		...(!viewer && field ? { field } : {}),
		...(viz && VIZ_OPTIONS(def).some(([v]) => v === viz) ? { viz } : {}),
	};
}

// Filters the demo has answers for: its periods, whole platforms, and a segment or a platform but not both.
function demoFilters(f: Filters): Filters {
	const segmented = !!f.segment || !!f.segments;
	return {
		...f,
		days: DEMO_PERIODS.includes(f.days) ? f.days : 30,
		from: undefined,
		to: undefined,
		runtime: "",
		version: "",
		country: "",
		grain: "day",
		platform: segmented ? "" : f.platform,
	};
}

function MetricList({
	spec,
	pick,
	allow,
}: {
	spec: WidgetSpec;
	pick: (m: MetricDef) => void;
	allow: (m: MetricDef) => boolean;
}) {
	const [search, setSearch] = useState("");
	const found = METRICS.filter(
		(m) => allow(m) && `${m.title} ${m.group} ${m.about}`.toLowerCase().includes(search.toLowerCase()),
	);
	return (
		<nav class="seglist" aria-label="Metrics" style={{ maxHeight: "75vh", overflowY: "auto" }}>
			<input
				class="input"
				aria-label="Search metrics"
				placeholder="Search metrics"
				value={search}
				onInput={(e) => setSearch(e.currentTarget.value)}
			/>
			{GROUPS.map(
				(g) =>
					found.some((m) => m.group === g) && (
						<div key={g} class="seglist">
							<div class="navgroup">{g}</div>
							{found
								.filter((m) => m.group === g)
								.map((m) => (
									<button
										type="button"
										key={m.id}
										class="nav"
										title={m.about}
										aria-current={spec.metric === m.id ? "page" : undefined}
										onClick={() => pick(m)}
									>
										{m.title}
									</button>
								))}
						</div>
					),
			)}
			{!found.length && <p class="muted">No metric matches “{search}”.</p>}
		</nav>
	);
}

// The settings a metric needs or takes beyond the filter bar: its breakdown, an event name, a field, a funnel, the
// retention events, and how to draw it.
function Settings({
	spec,
	set,
	game,
	funnels,
}: {
	spec: WidgetSpec;
	set: (s: WidgetSpec) => void;
	game: Game;
	funnels: SavedFunnel[] | null;
}) {
	const { viewer, filters } = useApp();
	const def = METRIC[spec.metric];
	// Compared segments are drawn as lines whatever was picked (see Widget), so the switch says so.
	const comparing = !!filters.segments?.length && !spec.dim && (def.kind === "series" || def.kind === "curve");
	const chosen = spec.viz ?? defaultViz(def, spec);
	const shown = comparing && (chosen === "area" || chosen === "number") ? "line" : chosen;
	const known = game.meta.fields;
	const fieldKeys = [
		...new Set(spec.event && Object.hasOwn(known, spec.event) ? known[spec.event] : Object.values(known).flat()),
	].sort();
	const dims: (Dim | null)[] = viewer
		? (DEMO.get(def.id) ?? [null])
		: [null, ...(def.dims ?? []).filter((d) => d !== "field" || fieldKeys.length > 0 || spec.dim === "field")];
	const retention = DEMO_RETENTION.findIndex((r) => sameEvents(r, spec));
	return (
		<div class="row" style={{ flexWrap: "wrap" }}>
			{dims.length > 1 && (
				<Pick
					label="Split by"
					value={spec.dim ?? ""}
					options={dims.map((d): [string, string] => [
						d ?? "",
						d === null ? "Don’t split" : d === "field" ? "Field…" : `By ${DIM_LABEL[d].toLowerCase()}`,
					])}
					off={false}
					set={(d) => {
						const { dim: _, field: __, ...rest } = spec;
						set(d ? { ...rest, dim: d as Dim, ...(d === "field" && spec.field ? { field: spec.field } : {}) } : rest);
					}}
				/>
			)}
			{def.event && !viewer && (
				<>
					<Text
						label={
							def.event === "custom" ? "Event name or prefix" : def.event === "text" ? "Message contains" : "Currency"
						}
						width={190}
						value={spec.event ?? ""}
						list="mw-explore-names"
						off={false}
						set={(v) => {
							const { event: _, ...rest } = spec;
							set(v ? { ...rest, event: v } : rest);
						}}
					/>
					<datalist id="mw-explore-names">
						{(def.event === "custom"
							? game.meta.events
							: def.event === "text"
								? []
								: def.unit === "money"
									? game.meta.money
									: game.meta.currencies
						).map((n) => (
							<option key={n} value={n} />
						))}
					</datalist>
				</>
			)}
			{(spec.dim === "field" || def.needs === "field") && !viewer && (
				<>
					<Text
						label={def.needs === "field" ? "Numeric field" : "Field to split by"}
						width={150}
						value={spec.field ?? ""}
						list="mw-explore-fields"
						placeholder={fieldKeys[0] ?? "hero"}
						off={false}
						set={(v) => {
							const { field: _, ...rest } = spec;
							set(v ? { ...rest, field: v } : rest);
						}}
					/>
					<datalist id="mw-explore-fields">
						{fieldKeys.map((k) => (
							<option key={k} value={k} />
						))}
					</datalist>
				</>
			)}
			{def.needs === "funnel" &&
				funnels &&
				(funnels.length ? (
					<Pick
						label="Funnel"
						value={spec.funnel ?? ""}
						options={funnels.map((f): [string, string] => [f.id, f.name])}
						off={false}
						set={(funnel) => set({ ...spec, funnel })}
					/>
				) : (
					<p class="muted">
						No saved funnels yet. Make one on the <a href={`#/g/${game.id}/funnels`}>Funnels page</a>.
					</p>
				))}
			{def.needs === "retention" && viewer && (
				<Pick
					label="Retention events"
					value={String(Math.max(0, retention))}
					options={DEMO_RETENTION.map((r, i): [string, string] => [
						String(i),
						`${r.start.name ?? "App launch"} to ${r.back.name ?? "app launch"}`,
					])}
					off={false}
					set={(i) => set({ ...spec, ...DEMO_RETENTION[Number(i)] })}
				/>
			)}
			{def.needs === "retention" && !viewer && spec.start && spec.back && (
				<>
					<fieldset class="rule" aria-label="Start event">
						<b>From</b>
						<EventPick
							event={spec.start}
							set={(start) => set({ ...spec, start })}
							off={false}
							names={namesFor(game, spec.start.type)}
							list="mw-explore-start"
						/>
					</fieldset>
					<fieldset class="rule" aria-label="Return event">
						<b>Back on</b>
						<EventPick
							event={spec.back}
							set={(back) => set({ ...spec, back })}
							off={false}
							names={namesFor(game, spec.back.type)}
							list="mw-explore-back"
						/>
					</fieldset>
				</>
			)}
			{VIZ_OPTIONS(def).length > 1 && (
				// biome-ignore lint/a11y/useSemanticElements: a fieldset brings a border and legend this one-line control does not want
				<div class="seg" role="group" aria-label="Show as">
					{VIZ_OPTIONS(def).map(([v, label]) => (
						<button type="button" key={v} aria-pressed={shown === v} onClick={() => set({ ...spec, viz: v })}>
							{label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

// "Add to dashboard…": one of the game's own dashboards, or a new one named after the chart.
function AddToDashboard({ widget, def }: { widget: WidgetSpec; def: MetricDef }) {
	const { game, dashboards, reloadDashboards } = useApp();
	const [open, setOpen] = useState(false);
	const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
	const [problem, setProblem] = useState("");
	if (!game) return null;
	const add = async (to: Dashboard | null) => {
		const board = to ?? { id: dashboardId(), name: widgetTitle(widget, def), layout: [], position: dashboards.length };
		setProblem("");
		try {
			await api(`/games/${game.id}/dashboards/${board.id}`, {
				method: "PUT",
				body: { name: board.name, layout: [...board.layout, widget], position: board.position ?? 0 },
			});
			reloadDashboards();
			setAdded({ id: board.id, name: board.name });
			setOpen(false);
		} catch (e) {
			setProblem((e as Error).message);
		}
	};
	return (
		<div style={{ position: "relative" }}>
			<button type="button" class="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
				<Icon name="plus" />
				Add to dashboard…
			</button>
			{open && (
				<div class="menu" style={{ left: "auto", minWidth: "220px" }}>
					{dashboards.map((d) => (
						<button type="button" key={d.id} class="nav" onClick={() => add(d)}>
							<Icon name="grid" />
							{d.name}
						</button>
					))}
					<button type="button" class="nav" onClick={() => add(null)}>
						<Icon name="plus" />A new dashboard
					</button>
				</div>
			)}
			{problem && <p class="err">{problem}</p>}
			{added && (
				<p class="muted" role="status">
					Added to {added.name}. <a href={`#/g/${game.id}/d/${added.id}`}>Open it</a>
				</p>
			)}
		</div>
	);
}

export function ExplorePage() {
	const { game, filters, setFilters, viewer, me, segments, segmentsLoaded } = useApp();
	const allow = (m: MetricDef) => !viewer || DEMO.has(m.id);
	const here = `#/g/${game?.id}/explore`;
	const read = () => readExplore(location.hash.split("?")[1] ?? "", allow);
	const [spec, setSpec] = useState<WidgetSpec>(() => fit(read().spec, viewer));
	const [done, setDone] = useState(false);
	const set = (s: WidgetSpec) => setSpec(fit(s, viewer));
	const def = METRIC[spec.metric];
	const funnels = useApi<{ funnels: SavedFunnel[] }>(
		game && def.needs === "funnel" ? `/games/${game.id}/funnels` : null,
	);

	// The address's filters, when it names any, replace the ones chosen; it is read again when it changes from outside
	// (a link followed, an edit by hand). What changes here is written back without a new history entry.
	const take = () => {
		const r = read();
		setSpec(fit(r.spec, viewer));
		if (r.filters) setFilters(viewer ? demoFilters(r.filters) : r.filters);
	};
	// The address last written from here: some browsers announce even that as a change, which is not one.
	const wrote = useRef<string | null>(null);
	useEffect(() => {
		take();
		const on = () => {
			if (location.hash === wrote.current) return;
			if (location.hash === here || location.hash.startsWith(`${here}?`)) take();
		};
		addEventListener("hashchange", on);
		return () => removeEventListener("hashchange", on);
	}, []);
	useEffect(() => {
		// The first time round the address's filters are still on their way in (take, above): writing now would put
		// the old ones back. take sets the question again, so this runs once more straight after.
		if (wrote.current === null) {
			wrote.current = "";
			return;
		}
		if (location.hash !== here && !location.hash.startsWith(`${here}?`)) return;
		const next = `${here}?${exploreQuery(spec, filters)}`;
		if (location.hash === next) return;
		wrote.current = next;
		history.replaceState(null, "", next);
	}, [spec, filters]);
	// Segments the game doesn't have (deleted, or from a link to another game) are dropped from the filters.
	useEffect(() => {
		if (!segmentsLoaded) return;
		const ids = segments.map((s) => s.id);
		const has = (id: string) => ids.includes(id);
		if ((filters.segment && !has(filters.segment)) || filters.segments?.some((id) => !has(id)))
			setFilters({
				segment: has(filters.segment) ? filters.segment : "",
				segments: filters.segments?.filter(has) ?? null,
			});
	}, [segmentsLoaded, segments, filters.segment, filters.segments]);
	// A funnel the game doesn't have gives way to its first saved one.
	const list = funnels.data?.funnels;
	useEffect(() => {
		if (!list || def.needs !== "funnel" || list.some((f) => f.id === spec.funnel)) return;
		const { funnel: _, ...rest } = spec;
		setSpec(list[0] ? { ...rest, funnel: list[0].id } : rest);
	}, [list, spec.metric, spec.funnel]);

	if (!game) return null;
	const editor = !viewer && !!me && can(principal(me), "analyse", game.id);
	const missing = widgetMissing(spec, def);
	// A funnel's chart is titled by the funnel's name, not its id.
	const funnelName = funnels.data?.funnels.find((f) => f.id === spec.funnel)?.name;
	const named = funnelName ? { title: widgetTitle({ ...spec, funnel: funnelName }, def) } : {};
	const pick = (m: MetricDef) => {
		const keep = spec.dim && spec.dim !== "field" && m.dims?.includes(spec.dim) ? { dim: spec.dim } : {};
		set({ metric: m.id, ...keep, ...(m.needs === "retention" ? RETENTION_DEFAULT : {}) });
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>Explore</h1>
					<p class="sub">
						Any metric, split, filtered, narrowed to a segment or compared across up to four. The address holds the
						question: copy it to show someone this chart.
					</p>
				</div>
				<div class="actions">
					<button
						type="button"
						class="btn quiet"
						onClick={() =>
							copy(location.href).then(
								() => {
									setDone(true);
									setTimeout(() => setDone(false), 1500);
								},
								() => {}, // the browser refused the clipboard: the button stays as it was
							)
						}
					>
						<Icon name={done ? "check" : "copy"} />
						{done ? "Copied" : "Copy link"}
					</button>
					{editor && !missing && <AddToDashboard widget={{ ...exploreWidget(spec, filters), ...named }} def={def} />}
				</div>
			</div>
			<FilterBar />
			<div class="segpage">
				<MetricList spec={spec} pick={pick} allow={allow} />
				<div class="panel">
					<p class="about" style={{ margin: 0 }}>
						{def.about}
					</p>
					<Settings spec={spec} set={set} game={game} funnels={funnels.data?.funnels ?? null} />
					{missing ? (
						<p class="muted">{missing}.</p>
					) : (
						<div class="sheet">
							<Widget key={spec.metric} spec={{ ...spec, ...named, w: 12 }} />
						</div>
					)}
				</div>
			</div>
		</>
	);
}

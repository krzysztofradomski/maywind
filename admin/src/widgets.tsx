// A widget is one metric drawn one way. Default and custom dashboards are both lists of widgets.

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { METRIC, type MetricDef, type Unit } from "../../src/catalogue.ts";
import type { Matcher } from "../../src/segments.ts";
import {
	CohortHeatmap,
	DataTable,
	FunnelBars,
	FunnelStream,
	Histogram,
	type Line,
	ScatterChart,
	Spark,
	TimeChart,
} from "./charts.tsx";
import {
	addDays,
	type Bins,
	binTable,
	chartFlags,
	copy,
	csv,
	dimLabel,
	entityColor,
	fmt,
	hourlyGrain,
	MAX_COMPARED,
	query,
	range,
	type Scatter,
	scatterTable,
	seriesName,
	useApi,
	useApis,
	useApp,
	type WidgetSpec,
} from "./lib.ts";

const PATHS: Record<string, string> = {
	chat: "M4 5h16v11H9l-5 4V5Z",
	info: "M12 16v-5m0-3h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
	table: "M3 6h18M3 12h18M3 18h18M9 6v12",
	download: "M12 4v11m0 0-4-4m4 4 4-4M5 20h14",
	x: "M6 6l12 12M18 6 6 18",
	plus: "M12 5v14M5 12h14",
	left: "M15 6l-6 6 6 6",
	right: "M9 6l6 6-6 6",
	width: "M4 12h16M4 12l4-4m-4 4 4 4m12-4-4-4m4 4-4 4",
	up: "M12 19V6m0 0-5 5m5-5 5 5",
	down: "M12 5v13m0 0-5-5m5 5 5-5",
	flat: "M5 12h14",
	wind: "M3 9h11a3 3 0 1 0-3-3M3 14h15a3 3 0 1 1-3 3M3 19h6",
	search: "M21 21l-4.3-4.3M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z",
	copy: "M9 9h10v10H9zM5 15V5h10",
	check: "M5 12l5 5 9-10",
	sun: "M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7 1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2-1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
	moon: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z",
	sliders: "M4 7h10m4 0h2M4 17h4m4 0h8M14 5v4M8 15v4",
	flask: "M9 3h6m-5 0v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9",
	grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
	gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8-3 2-1-2-4-2 1-2-1.2V4h-4v2.8L10 8 8 7 6 11l2 1v0l-2 1 2 4 2-1 2 1.2V20h4v-2.8l2-1.2 2 1 2-4-2-1Z",
	home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
	chart: "M4 20V10m6 10V4m6 16v-8m4 8H2",
	out: "M15 4h4v16h-4M10 8l-4 4 4 4m-4-4h11",
	edit: "M4 20h4L19 9l-4-4L4 16v4Z",
	bolt: "M13 3 5 14h6l-1 7 8-11h-6l1-7Z",
	funnel: "M3 5h18l-7 8v6l-4 2v-8L3 5Z",
	alert: "M12 3 2 20h20L12 3Zm0 7v5m0 3h.01",
	bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2Zm4 4h4",
	mail: "M3 6h18v12H3zM3 7l9 6 9-6",
	person: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0",
	people: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-6 9a6 6 0 0 1 12 0m2-9a3 3 0 1 0 0-6m4 15a6 6 0 0 0-4-5.6",
};
/** Text with a Copy button. A `secret` (a value shown once) starts hidden, with a button to show it. */
export function Code({ text, secret = false }: { text: string; secret?: boolean }) {
	const [done, setDone] = useState(false);
	const [failed, setFailed] = useState(false);
	const [shown, setShown] = useState(!secret);
	const button = useRef<HTMLButtonElement>(null);
	// For a secret: the next thing a keyboard or screen reader user needs is to copy it.
	useEffect(() => {
		if (secret) button.current?.focus();
	}, [secret]);
	return (
		<>
			<div class={`codeblock ${secret ? "secret" : ""}`}>
				<code>{shown ? text : "•".repeat(24)}</code>
				<span class="code-actions">
					{secret && (
						<button type="button" class="btn small" onClick={() => setShown(!shown)}>
							{shown ? "Hide" : "Show"}
						</button>
					)}
					<button
						ref={button}
						type="button"
						class="btn small"
						onClick={() => {
							setFailed(false);
							copy(text).then(
								() => {
									setDone(true);
									setTimeout(() => setDone(false), 1500);
								},
								() => setFailed(true),
							);
						}}
					>
						<Icon name={done ? "check" : "copy"} />
						{done ? "Copied" : "Copy"}
					</button>
				</span>
			</div>
			{failed && (
				<p class="err" role="alert">
					Couldn't copy: the browser refused. {shown ? "Select the text" : "Press Show, select the text"} and copy it by
					hand.
				</p>
			)}
		</>
	);
}

export function Icon({ name, class: cls = "icon" }: { name: string; class?: string }) {
	return (
		<svg
			class={cls}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d={PATHS[name] ?? PATHS.info} />
		</svg>
	);
}

type SeriesData = {
	kind: "series";
	unit: Unit;
	days: string[];
	grain?: "day" | "hour";
	series: { key: string; values: (number | null)[] }[];
	total: number | null;
	totalLabel: string;
	note?: string;
};
type CurveData = {
	kind: "curve";
	unit: Unit;
	x: number[];
	series: { key: string; values: (number | null)[] }[];
	note?: string;
};
type TableData = {
	kind: "table" | "funnel";
	columns: { key: string; title: string; unit?: Unit | "text" }[];
	rows: Record<string, string | number | null>[];
	note?: string;
};
type CohortData = {
	kind: "cohort";
	offsets: number[];
	cohorts: { day: string; size: number; values: (number | null)[] }[];
	average: (number | null)[];
};
type HistogramData = Bins & { kind: "histogram"; note?: string };
type ScatterData = Scatter & { kind: "scatter"; note?: string };
type Data = SeriesData | CurveData | TableData | CohortData | HistogramData | ScatterData;

const eventName = (m: Matcher) => m.name ?? (m.type === "session_start" ? "app launch" : `any ${m.type}`);

export const widgetTitle = (spec: WidgetSpec, def: MetricDef) =>
	spec.title ??
	`${def.title}${spec.event ? `: ${spec.event}` : ""}${
		spec.start && spec.back ? `: ${eventName(spec.start)} to ${eventName(spec.back)}` : ""
	}${spec.funnel ? `: ${spec.funnel}` : ""}${def.needs === "field" && spec.field ? ` of ${spec.field}` : ""}${
		spec.dim
			? ` by ${spec.dim === "field" && spec.field ? `field ${spec.field}` : dimLabel(spec.dim).toLowerCase()}`
			: ""
	}`;

/** What a widget still lacks before it can run, as a hint for the button that would save it; "" when nothing. */
export const widgetMissing = (spec: WidgetSpec, def: MetricDef) =>
	def.needs === "funnel" && !spec.funnel
		? "Pick a saved funnel first"
		: def.needs === "field" && !spec.field
			? "Name the numeric field first"
			: spec.dim === "field" && !spec.field
				? "Name the field to split by first"
				: "";

export const defaultViz = (def: MetricDef, spec: WidgetSpec) =>
	def.kind === "series"
		? def.additive
			? "bar"
			: spec.dim
				? "line"
				: "area"
		: def.kind === "funnel"
			? "stream"
			: def.kind;

export function VIZ_OPTIONS(def: MetricDef): [string, string][] {
	if (def.kind === "series")
		return [
			["line", "Line"],
			["area", "Area"],
			["bar", "Bars"],
			["number", "Big number"],
			["table", "Table"],
		];
	if (def.kind === "funnel")
		return [
			["stream", "Stream"],
			["table", "Table"],
		];
	if (def.kind === "curve")
		return [
			["line", "Line"],
			["table", "Table"],
		];
	if (def.kind === "histogram")
		return [
			["histogram", "Bars"],
			["table", "Table"],
		];
	if (def.kind === "scatter")
		return [
			["scatter", "Points"],
			["table", "Table"],
		];
	return [[def.kind, def.kind === "cohort" ? "Heatmap" : "Table"]];
}

export function Delta({
	now,
	before,
	good = "up",
	unit,
}: {
	now: number | null;
	before: number | null;
	good?: "up" | "down";
	unit?: Unit;
}) {
	if (now === null || before === null || (!before && unit !== "percent"))
		return <span class="delta">no earlier data</span>;
	// Rates compare in points; everything else in percent.
	const diff = unit === "percent" ? now - before : ((now - before) / before) * 100;
	const flat = Math.abs(diff) < 0.5;
	const isGood = diff > 0 === (good === "up");
	return (
		<span class={`delta ${flat ? "" : isGood ? "good" : "bad"}`}>
			<Icon name={flat ? "flat" : diff > 0 ? "up" : "down"} class="icon" />
			<i>{flat ? "no change" : `${Math.abs(Math.round(diff * 10) / 10)}${unit === "percent" ? " pts" : "%"}`}</i> vs
			before
		</span>
	);
}

// Several answers to one question, one per compared segment, as one chart: each answer's line, keyed by its segment's
// id (two segments may share a name).
function sideBySide(answers: (SeriesData | CurveData)[], ids: string[]): SeriesData | CurveData {
	const series = answers.map((a, i) => ({ key: ids[i], values: a.series[0]?.values ?? [] }));
	const first = answers[0];
	// A headline belongs to one segment, so the combined chart has none.
	return first.kind === "series" ? { ...first, series, total: null, note: undefined } : { ...first, series };
}

function asTable(d: SeriesData | CurveData, label: (key: string) => string): TableData {
	const x = d.kind === "series" ? d.days : d.x;
	return {
		kind: "table",
		columns: [
			{
				key: "x",
				title: d.kind === "series" ? (d.grain === "hour" ? "Hour (UTC)" : "Day") : "Days since first day",
				unit: "text",
			},
			...d.series.map((s) => ({ key: s.key, title: label(s.key), unit: d.unit })),
		],
		rows: x
			.map((v, i) => ({
				x: d.kind === "series" && d.grain === "hour" ? `${String(v).replace("T", " ")}:00` : String(v),
				...Object.fromEntries(d.series.map((s) => [s.key, s.values[i]])),
			}))
			.reverse(),
	};
}

export function Widget({
	spec,
	edit,
	index,
}: {
	spec: WidgetSpec;
	index?: number;
	edit?: {
		change: (s: WidgetSpec) => void;
		remove: () => void;
		move: (by: number) => void;
		drop: (from: number) => void;
	};
}) {
	const { game, filters, segments, ask } = useApp();
	const def = METRIC[spec.metric];
	const [about, setAbout] = useState(false);
	const [asRows, setAsRows] = useState(false);
	const [over, setOver] = useState(false);
	// A funnel chart whose funnel was deleted has nothing to ask for: it says so instead.
	const base = game && def && !spec.funnel_deleted ? `/games/${game.id}/metrics/${spec.metric}` : null;
	// A widget's own segment wins over the filter bar's. One that was deleted leaves the widget showing all installs.
	// So does a comparison whose segments were all deleted.
	const left = spec.segments?.filter((id) => !spec.segments_deleted?.includes(id));
	const own = spec.segment
		? { segment: spec.segment_deleted ? "" : spec.segment }
		: left && !left.length
			? { segment: "" }
			: {};
	const events = spec.start && spec.back ? { start: JSON.stringify(spec.start), back: JSON.stringify(spec.back) } : {};
	const extra = {
		dim: spec.dim ?? undefined,
		event: spec.event ?? undefined,
		field: spec.dim === "field" || def?.needs === "field" ? (spec.field ?? undefined) : undefined,
		// The widget's own grain wins over the Day/Hour switch; either way only where the period and metric allow it.
		grain: def ? hourlyGrain(spec.grain ? { ...filters, grain: spec.grain } : filters, def) : undefined,
		funnel: spec.funnel ?? undefined,
		...events,
		...own,
	};
	// Comparing segments draws a one-line chart (a series or a curve, with no breakdown) once per segment, one line
	// each. A chart with a breakdown already has a line per group, so it keeps the filter bar's segment instead.
	// A widget that compares segments of its own (saved from Explore) compares those, less any that were deleted.
	const oneLine = !spec.dim && (def?.kind === "curve" || def?.kind === "series");
	const mine = left;
	const compared = !oneLine ? [] : (mine ?? (spec.segment ? [] : (filters.segments ?? []))).slice(0, MAX_COMPARED);
	const one = useApi<Data>(base && !compared.length ? `${base}?${query(filters, extra)}` : null);
	const many = useApis<SeriesData | CurveData>(
		base ? compared.map((id) => `${base}?${query(filters, { ...extra, segment: id })}`) : [],
	);
	const nameOf = (id: string) => segments.find((s) => s.id === id)?.name ?? id;
	const data: Data | null = compared.length ? many.data && sideBySide(many.data, compared) : one.data;
	const error = compared.length ? many.error : one.error;
	const loading = compared.length ? many.loading : one.loading;
	const stale = !compared.length && one.stale;
	const r = range(filters);
	const span = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86400000) + 1;
	const wantCompare = filters.compare && def?.kind === "series" && !spec.dim && !compared.length;
	const prev = useApi<SeriesData>(
		base && wantCompare
			? `${base}?${query({ ...filters, from: addDays(r.from, -span), to: addDays(r.from, -1) }, extra)}`
			: null,
	);
	if (!def)
		return (
			<div class="cell" style={{ "--w": spec.w ?? 6 }}>
				<div class="empty err">Unknown metric “{spec.metric}”.</div>
			</div>
		);

	const title = widgetTitle(spec, def);
	// With a reporting currency (Settings), every money metric is converted into it.
	const currency = game?.meta.reporting ?? game?.meta.money[0] ?? "USD";
	const chosen = spec.viz ?? defaultViz(def, spec);
	// Segments side by side are lines: an area under one of them would read as a total, and a big number has one series.
	const viz = asRows ? "table" : compared.length && (chosen === "area" || chosen === "number") ? "line" : chosen;
	const colorFor = (key: string) => entityColor(spec.dim, key);
	const label = (key: string) => (compared.length ? nameOf(key) : seriesName(key, def.title));

	let body: ComponentChildren = null,
		big: ComponentChildren = null,
		download: (() => void) | null = null;
	if (spec.funnel_deleted) body = <div class="empty">Funnel deleted: pick another funnel or remove this chart.</div>;
	else if (error && !data) body = <div class="empty err">{error}</div>;
	else if (!data) body = <div class="empty">{loading ? "" : "No data"}</div>;
	else if (data.kind === "series" || data.kind === "curve") {
		const table = asTable(data, label);
		download = () =>
			csv(
				table.columns.map((c) => c.title),
				table.rows.map((row) => table.columns.map((c) => row[c.key])),
				spec.metric,
			);
		const lines: Line[] = data.series.map((s) => ({
			key: s.key,
			label: label(s.key),
			values: s.values,
			color: colorFor(s.key),
		}));
		const hasData = data.series.some((s) => s.values.some((v) => v));
		if (data.kind === "series") {
			if (data.total !== null) {
				big = (
					<div class="big">
						{fmt(data.total, data.unit, currency)}
						<small>{data.totalLabel}</small>
						{wantCompare && prev.data && (
							<>
								{" "}
								<Delta now={data.total} before={prev.data.total} good={def.good} unit={data.unit} />
							</>
						)}
					</div>
				);
			}
			if (wantCompare && prev.data && lines.length === 1)
				lines.push({ key: "Period before", values: prev.data.series[0]?.values ?? [], quiet: true });
		}
		if (viz === "table") body = <DataTable columns={table.columns} rows={table.rows} currency={currency} />;
		else if (!hasData)
			body = <div class="empty">Nothing recorded for this period{spec.event ? ` for “${spec.event}”` : ""}.</div>;
		else if (data.kind === "curve")
			body = (
				<TimeChart
					x={data.x}
					series={lines}
					unit={data.unit}
					currency={currency}
					label={title}
					xLabel={((v: number) => `Day ${v}`) as never}
				/>
			);
		else if (viz === "number")
			body = (
				<div style={{ marginTop: "auto" }}>
					<Spark values={data.series[0].values.map((v) => v ?? 0)} width={220} height={54} />
				</div>
			);
		else {
			// A chart split by version shows the versions themselves.
			const versions = spec.dim === "version" ? [] : (game?.meta.versions ?? []);
			body = (
				<TimeChart
					x={data.days}
					series={lines}
					unit={data.unit}
					currency={currency}
					kind={viz as "line" | "area" | "bar"}
					flags={chartFlags(data.days, versions, game?.changes)}
					label={title}
				/>
			);
		}
	} else if (data.kind === "histogram") {
		const table = binTable(data, currency);
		download = () => csv(table.csv.columns, table.csv.rows, spec.metric);
		if (!data.n)
			body = <div class="empty">Nothing recorded for this period{spec.event ? ` for “${spec.event}”` : ""}.</div>;
		else if (viz === "table") body = <DataTable columns={table.columns} rows={table.rows} currency={currency} />;
		else {
			big = (
				<div class="big">
					{fmt(data.median, data.unit, currency)}
					<small>median of {fmt(data.n, "count")}</small>
				</div>
			);
			body = <Histogram data={data} currency={currency} label={title} />;
		}
	} else if (data.kind === "scatter") {
		const table = scatterTable(data);
		download = () => csv(table.csv.columns, table.csv.rows, spec.metric);
		if (!data.points.length)
			body = <div class="empty">Nothing recorded for this period{spec.event ? ` for “${spec.event}”` : ""}.</div>;
		else if (viz === "table") body = <DataTable columns={table.columns} rows={table.rows} currency={currency} />;
		else body = <ScatterChart data={data} label={title} />;
	} else if (data.kind === "cohort") body = <CohortHeatmap data={data} />;
	else {
		download = () =>
			csv(
				data.columns.map((c) => c.title),
				data.rows.map((row) => data.columns.map((c) => row[c.key])),
				spec.metric,
			);
		body =
			data.kind === "funnel" && viz !== "table" ? (
				def.needs === "funnel" ? (
					<FunnelBars rows={data.rows} dim={spec.dim ?? ""} />
				) : (
					<FunnelStream rows={data.rows} />
				)
			) : (
				<DataTable columns={data.columns} rows={data.rows} currency={currency} />
			);
	}
	const canTable =
		data &&
		(data.kind === "series" ||
			data.kind === "curve" ||
			data.kind === "funnel" ||
			data.kind === "histogram" ||
			data.kind === "scatter") &&
		spec.viz !== "table";

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dragging reorders tiles; "Move earlier" and "Move later" do it from the keyboard
		<section
			class={`cell${over ? " over" : ""}`}
			style={{ "--w": spec.w ?? 6 }}
			draggable={!!edit}
			onDragStart={(e) => e.dataTransfer?.setData("text/plain", String(index))}
			onDragOver={(e) => {
				if (edit) {
					e.preventDefault();
					setOver(true);
				}
			}}
			onDragLeave={() => setOver(false)}
			onDrop={(e) => {
				setOver(false);
				if (edit) {
					e.preventDefault();
					edit.drop(Number(e.dataTransfer?.getData("text/plain")));
				}
			}}
		>
			<div class="whead">
				<div>
					<h3>{title}</h3>
					{big}
				</div>
				<div class="tools">
					{edit ? (
						<>
							<button type="button" class="tool" title="Move earlier" onClick={() => edit.move(-1)}>
								<Icon name="left" />
							</button>
							<button type="button" class="tool" title="Move later" onClick={() => edit.move(1)}>
								<Icon name="right" />
							</button>
							<button
								type="button"
								class="tool"
								title="Change width"
								onClick={() =>
									edit.change({
										...spec,
										w: ({ 3: 4, 4: 6, 6: 8, 8: 12, 12: 3 } as Record<number, number>)[spec.w ?? 6] ?? 6,
									})
								}
							>
								<Icon name="width" />
							</button>
							<button type="button" class="tool" title="Remove" onClick={edit.remove}>
								<Icon name="x" />
							</button>
						</>
					) : (
						<>
							<button
								type="button"
								class="tool"
								title="What is this?"
								aria-pressed={about}
								onClick={() => setAbout(!about)}
							>
								<Icon name="info" />
							</button>
							{ask && base && (
								<button
									type="button"
									class="tool"
									title="Ask about this"
									onClick={() =>
										ask(`Explain the "${title}" chart for ${r.from} to ${r.to}: what changed, and what is behind it?`)
									}
								>
									<Icon name="chat" />
								</button>
							)}
							{canTable && (
								<button
									type="button"
									class="tool"
									title="Show as a table"
									aria-pressed={asRows}
									onClick={() => setAsRows(!asRows)}
								>
									<Icon name="table" />
								</button>
							)}
							{download && (
								<button type="button" class="tool" title="Download CSV" onClick={download}>
									<Icon name="download" />
								</button>
							)}
						</>
					)}
				</div>
			</div>
			{about && <p class="about">{def.about}</p>}
			<div class={`wbody${stale ? " stale" : ""}`}>{body}</div>
			{data && data.kind !== "cohort" && data.kind !== "funnel" && data.note && (
				<p class="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
					{data.note}
				</p>
			)}
			{!!spec.segments_deleted?.length && (
				<p class="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
					{spec.segments_deleted.length > 1 ? "Segments" : "Segment"} deleted: {spec.segments_deleted.join(", ")}.{" "}
					{!mine?.length
						? "This chart shows all players."
						: spec.segments_deleted.length > 1
							? "This chart leaves them out."
							: "This chart leaves it out."}
				</p>
			)}
			{spec.segment && (
				<p class="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
					{spec.segment_deleted
						? "Segment deleted: this chart shows all players."
						: `Only players in ${nameOf(spec.segment)}.`}
				</p>
			)}
		</section>
	);
}

export function Sheet({ layout }: { layout: WidgetSpec[] }) {
	return (
		<div class="sheet">
			{layout.map((spec, i) => (
				<Widget key={`${i}-${spec.metric}-${spec.dim ?? ""}-${spec.viz ?? ""}`} spec={spec} />
			))}
		</div>
	);
}

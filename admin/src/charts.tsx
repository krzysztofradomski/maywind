// Hand-drawn SVG charts. Thin marks, hairline grid, a tooltip that lists every series, keyboard access.
import { useMemo, useState } from "preact/hooks";
import type { Unit } from "../../src/catalogue.ts";
import {
	along,
	type Bins,
	bucketLabel,
	bucketTitle,
	dayLabel,
	entityColor,
	type Flag,
	fmt,
	quadrant,
	type Scatter,
	SERIES,
	scatterMiddle,
	useSize,
} from "./lib.ts";

/** key identifies a line (unique in its chart); label is what the legend and tooltip show, the key when absent. */
export type Line = { key: string; label?: string; values: (number | null)[]; color?: string; quiet?: boolean };

function niceMax(max: number, unit: Unit) {
	if (!(max > 0)) return unit === "percent" ? 100 : 4;
	if (unit === "percent" && max > 50 && max <= 100) return 100;
	const raw = max / 4;
	const pow = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s * 4 >= max)!;
	return step * 4;
}

const topRounded = (x: number, y: number, w: number, h: number, r: number) => {
	const q = Math.min(r, h, w / 2);
	return `M${x},${y + h}V${y + q}Q${x},${y} ${x + q},${y}H${x + w - q}Q${x + w},${y} ${x + w},${y + q}V${y + h}Z`;
};

/** Where a tooltip for the point at x goes: to its right, or to its left once x is past 60% of the width. */
const tipAt = (x: number, w: number, top = 8, gap = 12) => ({
	...(x > w * 0.6 ? { right: `${Math.max(0, w - x + gap)}px` } : { left: `${x + gap}px` }),
	top: `${top}px`,
});

/** Left and right read a chart's n points one by one; Escape stops. */
const arrowKeys = (n: number, set: (to: (at: number | null) => number | null) => void) => (e: KeyboardEvent) => {
	if (e.key === "ArrowRight") set((at) => Math.min(n - 1, (at ?? -1) + 1));
	if (e.key === "ArrowLeft") set((at) => Math.max(0, (at ?? n) - 1));
	if (e.key === "Escape") set(() => null);
};

function Legend({ items, box }: { items: { key: string; label?: string; color: string }[]; box?: boolean }) {
	return (
		<div class="legend">
			{items.map((s) => (
				<span key={s.key}>
					<i class={box ? "key box" : "key"} style={{ background: s.color }} />
					{s.label ?? s.key}
				</span>
			))}
		</div>
	);
}

export function TimeChart({
	x,
	series,
	unit,
	currency,
	kind = "line",
	flags = [],
	height = 220,
	xLabel = bucketLabel,
	xTitle = xLabel === bucketLabel ? bucketTitle : xLabel,
	label,
}: {
	x: (string | number)[];
	series: Line[];
	unit: Unit;
	currency?: string;
	kind?: "line" | "area" | "bar";
	flags?: Flag[];
	height?: number;
	xLabel?: (v: never) => string;
	/** The tooltip's heading for a point; the axis label when absent (hourly charts name the day here too). */
	xTitle?: (v: never) => string;
	label: string;
}) {
	const [ref, w] = useSize<HTMLDivElement>();
	const [hover, setHover] = useState<number | null>(null);
	const lines = series.map((s, i) => ({ ...s, color: s.color ?? (s.quiet ? "var(--ink-3)" : SERIES[i % 8]) }));
	const n = x.length;
	const pad = { l: 44, r: 14, t: flags.length ? 22 : 10, b: 24 };
	const iw = Math.max(10, w - pad.l - pad.r),
		ih = height - pad.t - pad.b;
	const bar = kind === "bar";
	const max = useMemo(
		() =>
			bar
				? Math.max(0, ...x.map((_, i) => lines.reduce((sum, s) => sum + (s.values[i] ?? 0), 0)))
				: Math.max(0, ...lines.flatMap((s) => s.values.map((v) => v ?? 0))),
		[series],
	);
	const top = niceMax(max, unit);
	const band = iw / Math.max(1, n);
	const xs = (i: number) => (bar ? pad.l + (i + 0.5) * band : pad.l + (n === 1 ? iw / 2 : (i * iw) / (n - 1)));
	const ys = (v: number) => pad.t + ih - (v / top) * ih;
	const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * top);
	const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 78))));
	const labelFn = xLabel as (v: string | number) => string;
	const titleFn = xTitle as (v: string | number) => string;

	// Where each flag's label goes: right of its line, or left of it at the chart's right edge. One that would overlap an
	// earlier flag's is left out (null); the tooltip names every change.
	const taken: [number, number][] = [];
	const flagLabels = flags.map((f) => {
		const width = f.label.length * 6;
		const end = xs(f.i) + 4 + width > w;
		const from = end ? xs(f.i) - 4 - width : xs(f.i) + 4;
		if (taken.some(([a, b]) => from < b + 6 && from + width > a - 6)) return null;
		taken.push([from, from + width]);
		return { x: end ? xs(f.i) - 4 : xs(f.i) + 4, anchor: end ? ("end" as const) : ("start" as const) };
	});

	const path = (values: (number | null)[]) => {
		let d = "",
			pen = false;
		values.forEach((v, i) => {
			if (v === null) {
				pen = false;
				return;
			}
			d += `${pen ? "L" : "M"}${xs(i).toFixed(1)},${ys(v).toFixed(1)}`;
			pen = true;
		});
		return d;
	};
	const pick = (clientX: number, el: Element) => {
		const px = clientX - el.getBoundingClientRect().left;
		const i = bar ? Math.floor((px - pad.l) / band) : Math.round(((px - pad.l) / iw) * (n - 1));
		setHover(Math.max(0, Math.min(n - 1, i)));
	};
	const shown = lines.filter((s) => !s.quiet);
	const single = shown.length === 1;

	return (
		<div class="chart" ref={ref}>
			{shown.length > 1 && <Legend items={shown} box={bar} />}
			{w > 0 && (
				<svg
					height={height}
					role="img"
					aria-label={label}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the arrow keys can read the chart point by point
					tabIndex={0}
					onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
					onPointerLeave={() => setHover(null)}
					onKeyDown={arrowKeys(n, setHover)}
					onBlur={() => setHover(null)}
				>
					{ticks.map((t) => (
						<g key={t}>
							<line class={t === 0 ? "axisline" : "gridline"} x1={pad.l} x2={pad.l + iw} y1={ys(t)} y2={ys(t)} />
							<text x={pad.l - 8} y={ys(t) + 3.5} text-anchor="end">
								{fmt(t, unit, currency, true)}
							</text>
						</g>
					))}
					{x.map(
						(v, i) =>
							i % every === 0 &&
							i + every / 2 < n + 1 && (
								<text key={i} x={xs(i)} y={height - 6} text-anchor="middle">
									{labelFn(v)}
								</text>
							),
					)}
					{flags.map((f, k) => (
						<g class="flag" key={f.i}>
							<line x1={xs(f.i)} x2={xs(f.i)} y1={pad.t - 4} y2={pad.t + ih} />
							{flagLabels[k] && (
								<text x={flagLabels[k].x} y={pad.t - 8} text-anchor={flagLabels[k].anchor}>
									{f.label}
								</text>
							)}
						</g>
					))}
					{hover !== null &&
						(bar ? (
							<rect x={pad.l + hover * band} y={pad.t} width={band} height={ih} fill="var(--wind-wash)" />
						) : (
							<line class="axisline" x1={xs(hover)} x2={xs(hover)} y1={pad.t} y2={pad.t + ih} />
						))}
					{bar ? (
						x.map((_, i) => {
							const bw = Math.max(2, Math.min(24, band - 3));
							let y = pad.t + ih;
							const segs = lines.filter((s) => (s.values[i] ?? 0) > 0);
							return segs.map((s, k) => {
								const h = Math.max(1, ((s.values[i] ?? 0) / top) * ih - (k < segs.length - 1 ? 2 : 0));
								y -= h;
								const el =
									k === segs.length - 1 ? (
										<path key={s.key} d={topRounded(xs(i) - bw / 2, y, bw, h, 4)} fill={s.color} />
									) : (
										<rect key={s.key} x={xs(i) - bw / 2} y={y} width={bw} height={h} fill={s.color} />
									);
								y -= 2;
								return el;
							});
						})
					) : (
						<>
							{(kind === "area" || single) && shown[0] && n > 1 && (
								<path
									d={`${path(shown[0].values.map((v) => v ?? 0))}L${xs(n - 1)},${ys(0)}L${xs(0)},${ys(0)}Z`}
									fill={shown[0].color}
									opacity=".1"
								/>
							)}
							{lines.map((s) => (
								<path
									key={s.key}
									d={path(s.values)}
									fill="none"
									stroke={s.color}
									stroke-width={s.quiet ? 1.5 : 2}
									stroke-linejoin="round"
									stroke-linecap="round"
									opacity={s.quiet ? 0.7 : 1}
								/>
							))}
							{n === 1 &&
								lines.map(
									(s) =>
										s.values[0] !== null && (
											<circle key={s.key} cx={xs(0)} cy={ys(s.values[0]!)} r="4" fill={s.color} />
										),
								)}
							{hover !== null &&
								lines.map(
									(s) =>
										s.values[hover] !== null &&
										s.values[hover] !== undefined && (
											<circle
												key={s.key}
												cx={xs(hover)}
												cy={ys(s.values[hover]!)}
												r="4.5"
												fill={s.color}
												stroke="var(--surface)"
												stroke-width="2"
											/>
										),
								)}
						</>
					)}
				</svg>
			)}
			{hover !== null && w > 0 && (
				<div class="tip" style={tipAt(xs(hover), w)}>
					<h4>{titleFn(x[hover])}</h4>
					{lines.map((s) => (
						<div key={s.key}>
							<i class="key" style={{ background: s.color }} />
							<em>{s.label ?? s.key}</em>
							<b>{fmt(s.values[hover], unit, currency)}</b>
						</div>
					))}
					{flags
						.find((f) => f.i === hover)
						?.notes.map((note) => (
							<p key={note}>{note}</p>
						))}
				</div>
			)}
		</div>
	);
}

export function Spark({
	values,
	width = 96,
	height = 28,
	color = "var(--wind)",
}: {
	values: number[];
	width?: number;
	height?: number;
	color?: string;
}) {
	const max = Math.max(1, ...values);
	const pts = values
		.map((v, i) => `${(i / Math.max(1, values.length - 1)) * (width - 4) + 2},${height - 3 - (v / max) * (height - 6)}`)
		.join(" ");
	return (
		<svg width={width} height={height} aria-hidden="true">
			<polyline
				points={pts}
				fill="none"
				stroke={color}
				stroke-width="1.75"
				stroke-linejoin="round"
				stroke-linecap="round"
			/>
		</svg>
	);
}

type Cohorts = {
	offsets: number[];
	cohorts: { day: string; size: number; values: (number | null)[] }[];
	average: (number | null)[];
};

export function CohortHeatmap({ data }: { data: Cohorts }) {
	const max = Math.max(
		1,
		...data.cohorts.flatMap((c) => c.values.map((v) => v ?? 0)),
		...data.average.map((v) => v ?? 0),
	);
	const cell = (v: number | null, key: number, title: string) => {
		if (v === null) return <td key={key} />;
		const p = 6 + (v / max) * 86;
		return (
			<td
				key={key}
				title={title}
				style={{
					background: `color-mix(in oklab, var(--seq) ${p.toFixed(0)}%, var(--surface))`,
					color: p > 52 ? "#fff" : "var(--ink)",
				}}
			>
				{fmt(v, "percent")}
			</td>
		);
	};
	if (!data.cohorts.length) return <div class="empty">No new players in this period yet.</div>;
	return (
		<div class="tablewrap" style={{ margin: 0 }}>
			<table class="cohort">
				<thead>
					<tr>
						<th>First day</th>
						<th>New players</th>
						{data.offsets.map((o) => (
							<th key={o}>Day {o}</th>
						))}
					</tr>
				</thead>
				<tbody>
					<tr class="avg">
						<th>All</th>
						<td class="size">
							{fmt(
								data.cohorts.reduce((n, c) => n + c.size, 0),
								"count",
							)}
						</td>
						{data.average.map((v, i) => cell(v, i, `All cohorts, day ${data.offsets[i]}`))}
					</tr>
					{data.cohorts.map((c) => (
						<tr key={c.day}>
							<th>{dayLabel(c.day)}</th>
							<td class="size">{fmt(c.size, "count")}</td>
							{c.values.map((v, i) =>
								cell(v, i, `${dayLabel(c.day)}: ${v ?? "–"}% came back on day ${data.offsets[i]}`),
							)}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

type Row = Record<string, string | number | null>;

// The progression funnel drawn as a stream of players who thins out stage by stage.
export function FunnelStream({ rows }: { rows: Row[] }) {
	const [ref, w] = useSize<HTMLDivElement>();
	const [hover, setHover] = useState<number | null>(null);
	if (!rows.length)
		return (
			<div class="empty" ref={ref}>
				No progress events in this period. Call maywind.progress("level-1", "start") when a stage begins.
			</div>
		);
	const n = rows.length;
	const cw = Math.max(74, w / n),
		width = cw * n,
		H = 236,
		cy = 104,
		thick = 128;
	const first = Number(rows[0].reached) || 1;
	const t = rows.map((r) => Math.max(3, (Number(r.reached) / first) * thick));
	const cx = (i: number) => cw * (i + 0.5);
	const edge = (sign: 1 | -1) => {
		let d = `M0,${cy + (sign * t[0]) / 2}L${cx(0)},${cy + (sign * t[0]) / 2}`;
		for (let i = 1; i < n; i++) {
			const x0 = cx(i - 1),
				x1 = cx(i),
				mid = (x0 + x1) / 2;
			d += `C${mid},${cy + (sign * t[i - 1]) / 2} ${mid},${cy + (sign * t[i]) / 2} ${x1},${cy + (sign * t[i]) / 2}`;
		}
		return `${d}L${width},${cy + (sign * t[n - 1]) / 2}`;
	};
	const topEdge = edge(-1),
		bottomEdge = edge(1);
	const closed =
		`${topEdge}L${width},${cy + t[n - 1] / 2}` +
		[...Array(n).keys()]
			.reverse()
			.map((i) => {
				if (i === n - 1) return `L${cx(i)},${cy + t[i] / 2}`;
				const x0 = cx(i + 1),
					x1 = cx(i),
					mid = (x0 + x1) / 2;
				return `C${mid},${cy + t[i + 1] / 2} ${mid},${cy + t[i] / 2} ${x1},${cy + t[i] / 2}`;
			})
			.join("") +
		`L0,${cy + t[0] / 2}Z`;
	const drops = rows.map((r) => Number(r.drop ?? 0));
	const worst = drops.slice(0, -1).reduce((best, d, i) => (d > drops[best] ? i : best), 0);
	const h = hover !== null ? rows[hover] : null;

	return (
		<div class="chart funnel" ref={ref}>
			{w > 0 && (
				<svg
					width={width}
					height={H}
					style={{ width: `${width}px` }}
					role="img"
					aria-label="Progression funnel: players reaching each stage"
				>
					<path d={closed} fill="var(--wind)" opacity=".16" />
					<path d={topEdge} fill="none" stroke="var(--wind)" stroke-width="2" />
					<path d={bottomEdge} fill="none" stroke="var(--wind)" stroke-width="2" />
					{rows.map((r, i) => (
						// biome-ignore lint/a11y/noStaticElementInteractions: each stage shows its numbers on hover and on keyboard focus
						<g
							class="col"
							key={String(r.stage)}
							tabIndex={0}
							onPointerEnter={() => setHover(i)}
							onPointerLeave={() => setHover(null)}
							onFocus={() => setHover(i)}
							onBlur={() => setHover(null)}
						>
							<rect class="hit" x={cw * i} y={0} width={cw} height={H} fill="transparent" />
							{i > 0 && <line class="gridline" x1={cw * i} x2={cw * i} y1={16} y2={H - 44} />}
							<text class="num" x={cx(i)} y={cy - t[i] / 2 - 9} text-anchor="middle">
								{fmt(Number(r.reached), "count", undefined, true)}
							</text>
							<text class="stage" x={cx(i)} y={H - 26} text-anchor="middle">
								{String(r.stage).length > 12 ? `${String(r.stage).slice(0, 11)}…` : String(r.stage)}
							</text>
							{i < n - 1 && (
								<text class="lost" x={cw * (i + 1)} y={H - 8} text-anchor="middle">
									−{fmt(drops[i], "percent")}
								</text>
							)}
						</g>
					))}
					{n > 1 && drops[worst] > 0 && (
						<g>
							<circle
								cx={cw * (worst + 1)}
								cy={cy + t[worst] / 2 + 12}
								r="5"
								fill="var(--sun)"
								stroke="var(--surface)"
								stroke-width="2"
							/>
							<text
								x={cw * (worst + 1) + 10}
								y={cy + t[worst] / 2 + 16}
								style={{ fill: "var(--ink)", fontWeight: 560 }}
							>
								biggest drop
							</text>
						</g>
					)}
				</svg>
			)}
			{h && hover !== null && (
				<div class="tip" style={tipAt(cx(hover), w, 6, 16)}>
					<h4>{String(h.stage)}</h4>
					<div>
						<em>Players reached</em>
						<b>{fmt(Number(h.reached), "count")}</b>
					</div>
					<div>
						<em>Completed it</em>
						<b>
							{fmt(Number(h.completed), "count")} ({fmt(h.completion as number, "percent")})
						</b>
					</div>
					<div>
						<em>Win rate per attempt</em>
						<b>{fmt(h.win_rate as number, "percent")}</b>
					</div>
					<div>
						<em>Failed attempts</em>
						<b>{fmt(Number(h.fails), "count")}</b>
					</div>
					{h.drop !== null && (
						<div>
							<em>Lost before next stage</em>
							<b>{fmt(Number(h.drop), "percent")}</b>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

export function DataTable({
	columns,
	rows,
	currency,
}: {
	columns: { key: string; title: string; unit?: Unit | "text" }[];
	rows: Row[];
	currency?: string;
}) {
	const firstNum = columns.find((c) => c.unit !== "text");
	const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
	const sorted = useMemo(() => {
		if (!sort) return rows;
		return [...rows].sort((a, b) => {
			const x = a[sort.key],
				y = b[sort.key];
			return (
				(typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""))) *
				sort.dir
			);
		});
	}, [rows, sort]);
	if (!rows.length) return <div class="empty">Nothing here for this period.</div>;
	const max = firstNum ? Math.max(1, ...rows.map((r) => Number(r[firstNum.key]) || 0)) : 1;
	return (
		<div class="tablewrap">
			<table class="data">
				<thead>
					<tr>
						{columns.map((c) => (
							<th
								key={c.key}
								class={c.unit === "text" ? "text" : ""}
								aria-sort={sort?.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
								onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === -1 ? 1 : -1 }))}
							>
								{c.title}
								{sort?.key === c.key ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{sorted.map((r, i) => (
						<tr key={i}>
							{columns.map((c) => (
								<td key={c.key} class={c.unit === "text" ? "text" : ""}>
									{c === firstNum && <i class="meter" style={{ width: `${((Number(r[c.key]) || 0) / max) * 70}px` }} />}
									{c.unit === "text" ? String(r[c.key] ?? "–") : fmt(r[c.key] as number | null, c.unit, currency)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** A distribution: one bar per range of values, a line at the median, the 90th percentile in the tooltip. */
export function Histogram({
	data,
	currency,
	height = 220,
	label,
}: {
	data: Bins;
	currency?: string;
	height?: number;
	label: string;
}) {
	const [ref, w] = useSize<HTMLDivElement>();
	const [hover, setHover] = useState<number | null>(null);
	const { bins, unit } = data;
	const n = bins.length;
	const pad = { l: 44, r: 14, t: 18, b: 24 };
	const iw = Math.max(10, w - pad.l - pad.r),
		ih = height - pad.t - pad.b;
	const top = niceMax(Math.max(0, ...bins.map((b) => b.n)), "count");
	const band = iw / Math.max(1, n);
	const ys = (v: number) => pad.t + ih - (v / top) * ih;
	const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * top);
	const shown = bins.reduce((sum, b) => sum + b.n, 0);
	const share = (count: number) => (shown ? `${Math.round((count / shown) * 1000) / 10}%` : "0%");
	const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 78))));
	const medianAt = data.median === null || !n ? null : pad.l + along(data, data.median) * iw;
	return (
		<div class="chart" ref={ref}>
			{w > 0 && (
				<svg
					height={height}
					role="img"
					aria-label={label}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the arrow keys can read the chart bar by bar
					tabIndex={0}
					onPointerMove={(e) => {
						const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
						setHover(Math.max(0, Math.min(n - 1, Math.floor((px - pad.l) / band))));
					}}
					onPointerLeave={() => setHover(null)}
					onKeyDown={arrowKeys(n, setHover)}
					onBlur={() => setHover(null)}
				>
					{ticks.map((t) => (
						<g key={t}>
							<line class={t === 0 ? "axisline" : "gridline"} x1={pad.l} x2={pad.l + iw} y1={ys(t)} y2={ys(t)} />
							<text x={pad.l - 8} y={ys(t) + 3.5} text-anchor="end">
								{fmt(t, "count", currency, true)}
							</text>
						</g>
					))}
					{bins.map(
						(b, i) =>
							i % every === 0 && (
								<text key={i} x={pad.l + i * band} y={height - 6} text-anchor="start">
									{fmt(b.from, unit, currency, true)}
								</text>
							),
					)}
					{hover !== null && (
						<rect x={pad.l + hover * band} y={pad.t} width={band} height={ih} fill="var(--wind-wash)" />
					)}
					{bins.map(
						(b, i) =>
							b.n > 0 && (
								<path
									key={i}
									d={topRounded(pad.l + i * band + 1, ys(b.n), Math.max(1, band - 2), Math.max(1, (b.n / top) * ih), 3)}
									fill={SERIES[0]}
								/>
							),
					)}
					{medianAt !== null && (
						<g class="flag">
							<line x1={medianAt} x2={medianAt} y1={pad.t - 4} y2={pad.t + ih} />
							<text
								x={medianAt > pad.l + iw * 0.7 ? medianAt - 4 : medianAt + 4}
								y={pad.t - 6}
								text-anchor={medianAt > pad.l + iw * 0.7 ? "end" : "start"}
							>
								median {fmt(data.median, unit, currency, true)}
							</text>
						</g>
					)}
				</svg>
			)}
			{hover !== null && w > 0 && (
				<div class="tip" style={tipAt(pad.l + (hover + 0.5) * band, w)}>
					<h4>
						{fmt(bins[hover].from, unit, currency)} to {fmt(bins[hover].to, unit, currency)}
					</h4>
					<div>
						<i class="key" style={{ background: SERIES[0] }} />
						<em>Count</em>
						<b>
							{fmt(bins[hover].n, "count")} ({share(bins[hover].n)})
						</b>
					</div>
					<div>
						<em>Median</em>
						<b>{fmt(data.median, unit, currency)}</b>
					</div>
					<div>
						<em>90th percentile</em>
						<b>{fmt(data.p90, unit, currency)}</b>
					</div>
				</div>
			)}
		</div>
	);
}

/** A feature matrix: a point per event, reach across and frequency up, with dashed lines at the median of each axis and
 *  the name of each quadrant in its corner. Labels that would sit on an earlier one are left out (the tooltip, the arrow
 *  keys and the table still give every point). */
export function ScatterChart({ data, height = 300, label }: { data: Scatter; height?: number; label: string }) {
	const [ref, w] = useSize<HTMLDivElement>();
	const [hover, setHover] = useState<number | null>(null);
	const { points } = data;
	const pad = { l: 44, r: 14, t: 18, b: 34 };
	const iw = Math.max(10, w - pad.l - pad.r),
		ih = height - pad.t - pad.b;
	const xTop = niceMax(Math.max(0, ...points.map((p) => p.x)), data.x.unit);
	const yTop = niceMax(Math.max(0, ...points.map((p) => p.y)), data.y.unit);
	const xs = (v: number) => pad.l + (v / xTop) * iw;
	const ys = (v: number) => pad.t + ih - (v / yTop) * ih;
	const mid = scatterMiddle(points);
	const ticks = [0, 0.25, 0.5, 0.75, 1];
	// Most reached first, as the Worker sorts them: the labels that fit are the ones that matter most.
	const taken: { x0: number; x1: number; y0: number; y1: number }[] = [];
	const labelled = new Set<number>();
	points.forEach((p, i) => {
		const x0 = xs(p.x) + 7,
			y0 = ys(p.y) - 6;
		const box = { x0, x1: x0 + p.key.length * 6.2, y0, y1: y0 + 12 };
		const hit = taken.some((t) => box.x0 < t.x1 && box.x1 > t.x0 && box.y0 < t.y1 && box.y1 > t.y0);
		if (!hit && box.x1 <= w - 2) {
			taken.push(box);
			labelled.add(i);
		}
	});
	const hint = (text: string, right: boolean, top: boolean) => (
		<text
			class="hint"
			x={right ? pad.l + iw - 4 : pad.l + 4}
			y={top ? pad.t + 12 : pad.t + ih - 6}
			text-anchor={right ? "end" : "start"}
		>
			{text}
		</text>
	);
	const at = hover === null ? null : points[hover];
	return (
		<div class="chart" ref={ref}>
			{w > 0 && (
				<svg
					height={height}
					role="img"
					aria-label={label}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the arrow keys can read the chart point by point
					tabIndex={0}
					onKeyDown={arrowKeys(points.length, setHover)}
					onBlur={() => setHover(null)}
				>
					{ticks.map((t) => (
						<g key={t}>
							<line
								class={t === 0 ? "axisline" : "gridline"}
								x1={pad.l}
								x2={pad.l + iw}
								y1={ys(t * yTop)}
								y2={ys(t * yTop)}
							/>
							<text x={pad.l - 8} y={ys(t * yTop) + 3.5} text-anchor="end">
								{fmt(t * yTop, data.y.unit, undefined, true)}
							</text>
							<text x={xs(t * xTop)} y={height - 18} text-anchor={t === 0 ? "start" : t === 1 ? "end" : "middle"}>
								{fmt(t * xTop, data.x.unit, undefined, true)}
							</text>
						</g>
					))}
					<text x={pad.l + iw} y={height - 4} text-anchor="end">
						{data.x.label} across, {data.y.label} (per active day) up
					</text>
					{points.length > 0 && (
						<g class="flag">
							<line x1={xs(mid.x)} x2={xs(mid.x)} y1={pad.t} y2={pad.t + ih} stroke-dasharray="3 3" />
							<line x1={pad.l} x2={pad.l + iw} y1={ys(mid.y)} y2={ys(mid.y)} stroke-dasharray="3 3" />
						</g>
					)}
					{hint("niche power use", false, true)}
					{hint("core", true, true)}
					{hint("rare", false, false)}
					{hint("tried once", true, false)}
					{points.map((p, i) => (
						<g key={p.key} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
							<circle cx={xs(p.x)} cy={ys(p.y)} r={hover === i ? 7 : 5} fill={SERIES[0]} fill-opacity={0.8} />
							{labelled.has(i) && (
								<text x={xs(p.x) + 7} y={ys(p.y) + 3.5}>
									{p.key}
								</text>
							)}
						</g>
					))}
				</svg>
			)}
			{at && w > 0 && (
				<div class="tip" style={tipAt(xs(at.x), w, Math.max(4, ys(at.y) - 20))}>
					<h4>{at.key}</h4>
					<div>
						<em>{data.x.label}</em>
						<b>{fmt(at.x, data.x.unit)}</b>
					</div>
					<div>
						<em>{data.y.label}</em>
						<b>{fmt(at.y, data.y.unit)} per active day</b>
					</div>
					<div>
						<em>Players</em>
						<b>{fmt(at.n, "count")}</b>
					</div>
					<div>
						<em>Reading</em>
						<b>{quadrant(at, mid)}</b>
					</div>
				</div>
			)}
		</div>
	);
}

/** A custom funnel's steps as bars, one set per breakdown group (dim "" for all installs together). */
export function FunnelBars({ rows, dim }: { rows: Row[]; dim: string }) {
	// One set of bars per group, in the order the Worker gives (most installs at the first step first).
	const groups = new Map<string, Row[]>();
	for (const r of rows) {
		const k = dim ? String(r[dim]) : "all";
		groups.set(k, [...(groups.get(k) ?? []), r]);
	}
	if (!groups.size) return <div class="empty">No players did the first step in this period.</div>;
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
									<b>{fmt(r.installs as number, "count")} players</b>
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

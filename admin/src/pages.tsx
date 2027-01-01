// Overview, dashboards (default and custom) and the live view.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { DIM_LABEL, type Dim, GROUPS, METRIC, METRICS, type Unit } from "../../src/catalogue.ts";
import { Spark } from "./charts.tsx";
import {
	type App,
	AppCtx,
	addDays,
	ago,
	api,
	can,
	canEditTemplates,
	type Dashboard,
	EVERYONE,
	type Filters,
	fmt,
	focusNow,
	type Game,
	hourlyGrain,
	MAX_COMPARED,
	nameChoices,
	platformColor,
	principal,
	query,
	range,
	type SavedFunnel,
	type ShareLink,
	type Template,
	useApi,
	useApp,
	type WidgetSpec,
} from "./lib.ts";
import { type ArrangedDashboard, OVERVIEW, PRESETS, RETENTION_DEFAULT } from "./presets.ts";
import { EventPick, namesFor } from "./segments.tsx";
import { useChange } from "./team.tsx";
import { Code, Delta, defaultViz, Icon, Sheet, VIZ_OPTIONS, Widget, widgetMissing, widgetTitle } from "./widgets.tsx";
import { wind } from "./wind.ts";

/** The period, platform and other filters, and the segment picker. `compare` offers the two compare switches, for
 *  pages whose charts can show the period before or one series per segment. */
export function FilterBar({ compare = true }: { compare?: boolean }) {
	const { filters, setFilters, game, viewer, segments } = useApp();
	const custom = !!(filters.from && filters.to);
	const shown = range(filters);
	// An emptied box goes back to the days chosen before.
	const dates = (from: string, to: string) =>
		setFilters(from && to ? { from, to } : { from: undefined, to: undefined });
	// The demo has answers for a platform or a segment, not both at once: picking one clears the other.
	const pick = (key: "platform" | "runtime" | "version" | "country" | "source", value: string) =>
		setFilters(
			viewer && key === "platform" && value ? { platform: value, segment: "", segments: null } : { [key]: value },
		);
	const select = (key: "platform" | "runtime" | "version" | "country" | "source", label: string, options: string[]) =>
		options.length > 1 && (
			<select
				class={`select${filters[key] ? " on" : ""}`}
				aria-label={label}
				value={filters[key]}
				onChange={(e) => pick(key, e.currentTarget.value)}
			>
				<option value="">{label}: all</option>
				{options.map((o) => (
					<option key={o} value={o}>
						{o}
					</option>
				))}
			</select>
		);
	return (
		<div class="filters">
			{/* biome-ignore lint/a11y/useSemanticElements: a fieldset brings a border and legend this one-line control does not want */}
			<div class="seg" role="group" aria-label="Period">
				{/* The demo has no answers for a single day. */}
				{(viewer ? [7, 14, 30, 90] : [1, 7, 14, 30, 90]).map((d) => (
					<button
						type="button"
						key={d}
						aria-pressed={!custom && filters.days === d}
						onClick={() => setFilters({ days: d, from: undefined, to: undefined })}
					>
						{d === 1 ? "Today" : `${d} days`}
					</button>
				))}
			</div>
			{/* By the hour (UTC) for short ranges. The demo has no hourly answers, so it doesn't offer the switch. */}
			{!viewer && hourlyGrain({ ...filters, grain: "hour" }, { hourly: true }) && (
				// biome-ignore lint/a11y/useSemanticElements: a fieldset brings a border and legend this one-line control does not want
				<div class="seg" role="group" aria-label="Chart grain">
					{(["day", "hour"] as const).map((g) => (
						<button
							type="button"
							key={g}
							aria-pressed={(filters.grain ?? "day") === g}
							onClick={() => setFilters({ grain: g })}
						>
							{g === "day" ? "Day" : "Hour"}
						</button>
					))}
				</div>
			)}
			{/* The demo has answers for whole periods and for platforms; other filters are for real data. */}
			{!viewer && (
				<>
					<input
						class="input"
						type="date"
						aria-label="From"
						value={shown.from}
						max={shown.to}
						onChange={(e) => dates(e.currentTarget.value, shown.to)}
					/>
					<input
						class="input"
						type="date"
						aria-label="To"
						value={shown.to}
						min={shown.from}
						onChange={(e) => dates(shown.from, e.currentTarget.value)}
					/>
				</>
			)}
			{game && select("platform", "Platform", game.meta.platforms)}
			{game && !viewer && select("runtime", "Runtime", game.meta.runtimes)}
			{game && !viewer && select("version", "Version", game.meta.versions.map((v) => v.version).reverse())}
			{game && !viewer && select("country", "Country", game.meta.countries)}
			{game && !viewer && select("source", "Source", game.meta.sources)}
			{compare && (
				<label class="switch">
					<input
						type="checkbox"
						checked={filters.compare}
						onChange={(e) => setFilters({ compare: e.currentTarget.checked })}
					/>{" "}
					Compare with the period before
				</label>
			)}
			{segments.length > 0 && (
				<select
					class={`select${filters.segment ? " on" : ""}`}
					aria-label="Segment"
					value={filters.segment}
					onChange={(e) =>
						setFilters({ segment: e.currentTarget.value, ...(viewer && e.currentTarget.value ? { platform: "" } : {}) })
					}
				>
					<option value="">Segment: all players</option>
					{segments.map((s) => (
						<option key={s.id} value={s.id}>
							{s.name}
						</option>
					))}
				</select>
			)}
			{compare && segments.length > 1 && (
				<label class="switch">
					<input
						type="checkbox"
						checked={!!filters.segments}
						onChange={(e) =>
							setFilters({
								segments: e.currentTarget.checked ? [] : null,
								...(viewer && e.currentTarget.checked ? { platform: "" } : {}),
							})
						}
					/>{" "}
					Compare segments
				</label>
			)}
			{compare && filters.segments && (
				// biome-ignore lint/a11y/useSemanticElements: a fieldset brings a border and legend this one-line control does not want
				<div class="seg" role="group" aria-label={`Segments to compare, up to ${MAX_COMPARED}`}>
					{segments.map((s) => {
						const on = filters.segments?.includes(s.id) ?? false;
						return (
							<label key={s.id} class="switch">
								<input
									type="checkbox"
									checked={on}
									disabled={!on && (filters.segments?.length ?? 0) >= MAX_COMPARED}
									onChange={(e) =>
										setFilters({
											segments: e.currentTarget.checked
												? [...(filters.segments ?? []), s.id]
												: (filters.segments ?? []).filter((id) => id !== s.id),
										})
									}
								/>{" "}
								{s.name}
							</label>
						);
					})}
				</div>
			)}
		</div>
	);
}

type Summary = {
	currency: string;
	/** The currencies revenue left out, when it is converted into the reporting currency. */
	note?: string;
	/** The same for the period before, which the changes compare with. */
	previous_note?: string;
	dau_by_day: number[];
	current: Record<string, number | null>;
	previous: Record<string, number | null>;
	insights: { tone: "good" | "bad" | "neutral"; title: string; detail: string; dashboard: string }[];
};

const KPIS: [key: string, label: string, unit: Unit, to: string, good?: "down"][] = [
	["active_installs", "Active players", "count", "engagement"],
	["new_installs", "New players", "count", "engagement"],
	["d1", "Day 1 retention", "percent", "retention"],
	["d7", "Day 7 retention", "percent", "retention"],
	["stickiness", "Stickiness", "percent", "engagement"],
	["session_length", "Average session", "seconds", "engagement"],
	["revenue", "Revenue", "money", "monetization"],
	["error_free_sessions", "Error-free sessions", "percent", "quality"],
];

export function Overview() {
	const { game, filters, go, ask } = useApp();
	const { data, stale } = useApi<Summary>(game && `/games/${game.id}/summary?${query(filters)}`);
	const live = useApi<{ active_installs: number }>(game && `/games/${game.id}/live`, 15000);
	const canvas = useRef<HTMLCanvasElement>(null);
	const playing = live.data?.active_installs ?? 0;
	useEffect(() => {
		if (!canvas.current) return;
		const w = wind(canvas.current, 26, 2);
		return () => w.stop();
	}, []);
	if (!game) return null;
	const link = (dash: string) => `#/g/${game.id}/d/${dash}`;
	const first = data?.insights[0];
	const askAbout = (f: { title: string; detail: string }) => () => {
		const r = range(filters);
		ask?.(`About this finding for ${r.from} to ${r.to}: "${f.title}" (${f.detail}). What is behind it?`);
	};
	const today = new Date().toISOString().slice(0, 10);
	const { from, to } = range(filters);
	// Today isn't over, so it isn't held against the whole day before.
	const onlyToday = from === today && to === today;
	const empty = data && !data.current.events;
	// Only a game nobody has ever played needs setting up; any other just had a quiet period.
	const unset = empty && !game.meta.installs;
	const lead = unset
		? {
				title: "Waiting for the first player",
				detail: "No events have arrived yet. Set up the SDK to see your players here.",
			}
		: (first ??
			(empty
				? {
						title: onlyToday ? "No players yet today" : "No players in this period",
						detail: "No events match the chosen period and filters. Widen the period to see earlier players.",
					}
				: { title: game.name, detail: "" }));
	// What a figure needs said beside it to be read right.
	const note = (key: string) => {
		const { active_installs: active, new_installs: fresh } = data?.current ?? {};
		// A version filter counts a new player under their first version and an active one under any, so the two can't be
		// subtracted.
		if (key === "active_installs" && active && fresh != null && fresh <= active && !filters.version)
			return fresh === active ? "all new this period" : `${fmt(active - fresh, "count")} returning`;
		// Daily players over 30-day players: while 30 days hold the game's whole life, the share reads high.
		if (key === "stickiness" && data?.current.stickiness != null && (game.meta.first_day ?? today) > addDays(to, -29))
			return "reads high: under 30 days of data";
		return null;
	};

	return (
		<>
			<div class="hero">
				<canvas ref={canvas} />
				<div class="lead">
					<a
						class={`pill now${playing ? " live" : ""}`}
						href={`#/g/${game.id}/live`}
						style={{ textDecoration: "none" }}
					>
						{playing ? <i class="pulse" /> : null}
						{playing ? `${playing} playing now` : "Nobody playing right now"}
					</a>
					<h2>{lead.title}</h2>
					<p>{lead.detail}</p>
					{ask && first && !unset && (
						<button type="button" class="ask" onClick={askAbout(first)}>
							Ask about this
						</button>
					)}
					{unset && (
						<a class="btn primary" style={{ alignSelf: "flex-start" }} href={`#/g/${game.id}/setup`}>
							Set up the SDK
						</a>
					)}
				</div>
				<ul class="findings">
					{data?.insights.slice(1).map((f) => (
						<li key={f.title}>
							<a href={link(f.dashboard)}>
								<Icon name={f.tone === "good" ? "up" : f.tone === "bad" ? "down" : "flat"} class={`tone ${f.tone}`} />
								<b>{f.title}</b>
								<span>{f.detail}</span>
							</a>
							{ask && (
								<button type="button" class="ask" onClick={askAbout(f)}>
									Ask about this
								</button>
							)}
						</li>
					))}
				</ul>
			</div>
			<FilterBar />
			<div class="kpis wide" style={{ opacity: stale ? 0.5 : 1 }}>
				{KPIS.map(([key, label, unit, to, good]) => (
					<a
						class="kpi"
						key={key}
						href={link(to)}
						onClick={(e) => {
							e.preventDefault();
							go(link(to));
						}}
					>
						<span>{label}</span>
						<b>{data ? fmt(data.current[key], unit, data.currency, true) : "–"}</b>
						{data &&
							(onlyToday ? (
								<span class="delta">so far today</span>
							) : (
								<Delta now={data.current[key]} before={data.previous[key]} good={good ?? "up"} unit={unit} />
							))}
						{note(key) && <span class="hint">{note(key)}</span>}
					</a>
				))}
			</div>
			{[data?.note, data?.previous_note].map(
				(note) =>
					note && (
						<p key={note} class="muted" role="note" style={{ fontSize: "12px", margin: "0" }}>
							{note}
						</p>
					),
			)}
			<Sheet layout={OVERVIEW} />
		</>
	);
}

// --- dashboards

function AddChart({ onAdd, onClose }: { onAdd: (s: WidgetSpec) => void; onClose: () => void }) {
	const { game, segments } = useApp();
	const [search, setSearch] = useState("");
	const [spec, setSpec] = useState<WidgetSpec | null>(null);
	const def = spec ? METRIC[spec.metric] : null;
	const saved = useApi<{ funnels: SavedFunnel[] }>(game && `/games/${game.id}/funnels`);
	const funnels = saved.data?.funnels ?? [];
	// The keys the chosen event carried lately (any event's, until one is named, or for a prefix).
	const known = game?.meta.fields ?? {};
	const fieldKeys = [
		...new Set(spec?.event && Object.hasOwn(known, spec.event) ? known[spec.event] : Object.values(known).flat()),
	].sort();
	// A widget holds whatever a metric needs: a saved funnel's id, a start and a return event, or a field's name.
	const found = METRICS.filter((m) => `${m.title} ${m.group} ${m.about}`.toLowerCase().includes(search.toLowerCase()));
	const missing = spec && def && widgetMissing(spec, def);
	// A funnel chart is titled by the funnel's name, not its id (a title typed below still wins).
	const funnelName = funnels.find((f) => f.id === spec?.funnel)?.name;
	const named = (s: WidgetSpec): WidgetSpec =>
		funnelName && def && !s.title ? { ...s, title: widgetTitle({ ...s, funnel: funnelName }, def) } : s;
	return (
		<div class="drawer" role="dialog" aria-label="Add a chart">
			<header>
				{spec && (
					<button type="button" class="tool" title="Back" onClick={() => setSpec(null)}>
						<Icon name="left" />
					</button>
				)}
				<h2>{def ? def.title : "Add a chart"}</h2>
				<button type="button" class="tool" title="Close" onClick={onClose}>
					<Icon name="x" />
				</button>
			</header>
			{!spec || !def ? (
				<div class="body">
					<input
						class="input"
						placeholder="Search metrics, e.g. retention, revenue, level"
						value={search}
						onInput={(e) => setSearch(e.currentTarget.value)}
						ref={focusNow}
					/>
					{GROUPS.map(
						(g) =>
							found.some((m) => m.group === g) && (
								<div key={g}>
									<div class="navgroup" style={{ margin: "6px 10px" }}>
										{g}
									</div>
									<div class="metricpick">
										{found
											.filter((m) => m.group === g)
											.map((m) => (
												<button
													type="button"
													key={m.id}
													onClick={() =>
														setSpec({
															metric: m.id,
															w: m.kind === "series" || m.kind === "curve" ? 6 : 12,
															...(m.needs === "retention" ? RETENTION_DEFAULT : {}),
															...(m.needs === "funnel" && funnels[0] ? { funnel: funnels[0].id } : {}),
														})
													}
												>
													<b>{m.title}</b>
													<small>{m.about}</small>
												</button>
											))}
									</div>
								</div>
							),
					)}
					{!found.length && <p class="muted">No metric matches “{search}”.</p>}
				</div>
			) : (
				<div class="body">
					<p class="about" style={{ margin: 0 }}>
						{def.about}
					</p>
					{def.event && (
						<label class="field">
							<span>
								{def.event === "custom"
									? "Which event? Leave empty for all, or use a prefix like shop:*"
									: def.event === "text"
										? "Only messages containing (optional)"
										: "Only this currency (optional)"}
							</span>
							<input
								class="input"
								list="mw-names"
								value={spec.event ?? ""}
								onInput={(e) => setSpec({ ...spec, event: e.currentTarget.value || null })}
								placeholder={def.event === "custom" ? "shop:buy" : def.event === "text" ? "WebGL" : "coins"}
							/>
							<datalist id="mw-names">
								{(game ? nameChoices(def, game.meta) : []).map((n) => (
									<option key={n} value={n} />
								))}
							</datalist>
						</label>
					)}
					{def.needs === "retention" && spec.start && spec.back && (
						<>
							<div class="field">
								<span>Start event: players are counted from the first time they do this in the period</span>
								<div class="row">
									<EventPick
										event={spec.start}
										set={(start) => setSpec({ ...spec, start })}
										off={false}
										names={game ? namesFor(game, spec.start.type) : []}
										list="mw-rt-start"
									/>
								</div>
							</div>
							<div class="field">
								<span>Return event: day N is the Nth day after the start event</span>
								<div class="row">
									<EventPick
										event={spec.back}
										set={(back) => setSpec({ ...spec, back })}
										off={false}
										names={game ? namesFor(game, spec.back.type) : []}
										list="mw-rt-back"
									/>
								</div>
							</div>
						</>
					)}
					{def.needs === "funnel" &&
						(funnels.length ? (
							<label class="field">
								<span>Funnel</span>
								<select
									class="select"
									value={spec.funnel ?? ""}
									onChange={(e) => setSpec({ ...spec, funnel: e.currentTarget.value })}
								>
									{funnels.map((f) => (
										<option key={f.id} value={f.id}>
											{f.name}
										</option>
									))}
								</select>
							</label>
						) : (
							<p class="muted">
								No saved funnels yet. Make one on the <a href={`#/g/${game?.id}/funnels`}>Funnels page</a> first.
							</p>
						))}
					{def.dims && (
						<label class="field">
							<span>Split by</span>
							<select
								class="select"
								value={spec.dim ?? ""}
								onChange={(e) => setSpec({ ...spec, dim: (e.currentTarget.value || null) as Dim | null })}
							>
								<option value="">Don’t split</option>
								{def.dims
									.filter((d) => d !== "field" || spec.dim === "field" || fieldKeys.length > 0)
									.map((d) => (
										<option key={d} value={d}>
											{d === "field" ? "Field…" : DIM_LABEL[d]}
										</option>
									))}
							</select>
						</label>
					)}
					{(spec.dim === "field" || def.needs === "field") && (
						<label class="field">
							<span>{def.needs === "field" ? "Numeric field" : "Field to split by"}</span>
							<input
								class="input"
								list="mw-fields"
								value={spec.field ?? ""}
								onInput={(e) => setSpec({ ...spec, field: e.currentTarget.value || null })}
								placeholder={fieldKeys[0] ?? "hero"}
							/>
							<datalist id="mw-fields">
								{fieldKeys.map((k) => (
									<option key={k} value={k} />
								))}
							</datalist>
						</label>
					)}
					{segments.length > 0 && (
						<label class="field">
							<span>Only players in</span>
							<select
								class="select"
								value={spec.segment ?? ""}
								onChange={(e) => {
									const { segment: _, ...rest } = spec;
									setSpec(e.currentTarget.value ? { ...rest, segment: e.currentTarget.value } : rest);
								}}
							>
								<option value="">The filter bar's segment, or all players</option>
								{segments.map((s) => (
									<option key={s.id} value={s.id}>
										{s.name}
									</option>
								))}
							</select>
						</label>
					)}
					{VIZ_OPTIONS(def).length > 1 && (
						<div class="field">
							<span>Show as</span>
							<div class="seg" style={{ justifySelf: "start" }}>
								{VIZ_OPTIONS(def).map(([v, label]) => (
									<button
										type="button"
										key={v}
										aria-pressed={(spec.viz ?? defaultViz(def, spec)) === v}
										onClick={() => setSpec({ ...spec, viz: v })}
									>
										{label}
									</button>
								))}
							</div>
						</div>
					)}
					<label class="field">
						<span>Title (optional)</span>
						<input
							class="input"
							value={spec.title ?? ""}
							placeholder={
								named({ ...spec, title: undefined }).title ?? widgetTitle({ ...spec, title: undefined }, def)
							}
							onInput={(e) => setSpec({ ...spec, title: e.currentTarget.value || undefined })}
						/>
					</label>
					<div class="sheet">
						<Widget spec={named({ ...spec, w: 12 })} />
					</div>
					<button
						type="button"
						class="btn primary"
						disabled={!!missing}
						title={missing || undefined}
						onClick={() => {
							onAdd(named(spec));
							setSpec(null);
						}}
					>
						<Icon name="plus" />
						Add to dashboard
					</button>
				</div>
			)}
		</div>
	);
}

/** A new dashboard's id. */
export const dashboardId = () => `d${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** A dashboard's share links: making one (shown once), the live ones, and revoking them. */
function SharePanel({ dashboard }: { dashboard: Dashboard }) {
	const { game } = useApp();
	const base = `/games/${game?.id}/shares`;
	const list = useApi<{ shares: ShareLink[] }>(game && base);
	const [days, setDays] = useState("");
	const [link, setLink] = useState("");
	const [error, setError] = useState("");
	const mine = (list.data?.shares ?? []).filter((s) => s.dashboard === dashboard.id);
	const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	const run = async (change: () => Promise<void>) => {
		setError("");
		try {
			await change();
		} catch (e) {
			setError((e as Error).message);
		}
	};
	return (
		<section class="panel stack shares" aria-label="Share links">
			<h2>Share links</h2>
			<p class="muted">
				Anyone with a link sees this dashboard's charts, read-only and without signing in. A link stops working when it
				is revoked or expires, when this dashboard is deleted, or when whoever made it loses access to this game.
			</p>
			<form
				class="filters"
				onSubmit={(e) => {
					e.preventDefault();
					void run(async () => {
						const made = await api<{ link: string }>(base, {
							method: "POST",
							body: { dashboard: dashboard.id, ...(days ? { expires_days: Number(days) } : {}) },
						});
						setLink(made.link);
						list.reload();
					});
				}}
			>
				<label class="field">
					<span>Expires in days (empty for never)</span>
					<input
						class="input"
						type="number"
						min="1"
						max="365"
						step="1"
						value={days}
						onInput={(e) => setDays(e.currentTarget.value)}
					/>
				</label>
				<button class="btn primary" type="submit">
					Create link
				</button>
			</form>
			{error && (
				<p class="err" role="alert">
					{error}
				</p>
			)}
			{link && (
				<div class="stack one-time">
					<p>Copy it now: it won't be shown again.</p>
					<Code key={link} text={link} secret />
				</div>
			)}
			{list.data && !mine.length && <p>No links yet.</p>}
			<ul>
				{mine.map((s) => (
					<li key={s.id}>
						Made {day(s.created_at)}, {s.expires_at ? `expires ${day(s.expires_at)}` : "never expires"}{" "}
						<button
							type="button"
							class="btn quiet danger"
							onClick={() =>
								void run(async () => {
									await api(`${base}/${s.id}`, { method: "DELETE" });
									list.reload();
								})
							}
						>
							Revoke
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

/** The deployment's templates, to start a dashboard in this game from. */
function TemplatePicker({ onPick }: { onPick: (t: Template) => void }) {
	const list = useApi<{ templates: Template[] }>("/templates");
	return (
		<section class="panel stack templates" aria-label="Templates">
			<h2>New from a template</h2>
			<p class="muted">
				Templates are dashboards saved for every game. A chart whose segment or funnel this game doesn't have says so.
			</p>
			{list.error && (
				<p class="err" role="alert">
					{list.error}
				</p>
			)}
			{list.data && !list.data.templates.length && (
				<p>No templates yet: an owner or admin saves one from any dashboard.</p>
			)}
			<ul>
				{list.data?.templates.map((t) => (
					<li key={t.id}>
						<button type="button" class="btn quiet" onClick={() => onPick(t)}>
							{t.name}
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

export function DashboardPage({ id }: { id: string }) {
	const { game, dashboards, reloadDashboards, go, viewer, me } = useApp();
	const preset = PRESETS.find((p) => p.id === id);
	const saved = dashboards.find((d) => d.id === id);
	const [draft, setDraft] = useState<Dashboard | null>(null);
	const [adding, setAdding] = useState(false);
	const [busy, setBusy] = useState(false);
	const [panel, setPanel] = useState<"" | "share" | "templates">("");
	const [note, setNote] = useState("");
	// The public demo never shares or makes templates; the Worker remains the authority for everyone else.
	const p = !viewer && me ? principal(me) : null;
	const analyse = !!p && !!game && can(p, "analyse", game.id);
	const templating = !!p && canEditTemplates(p);
	// No reset when id changes: <main> is keyed by the dashboard, so another dashboard is a fresh page. (A reset effect
	// also ran on mount, after paint, and closed a panel opened by a click that came first.)
	// A brand-new custom dashboard opens straight into editing.
	useEffect(() => {
		if (saved && !saved.layout.length && !draft) {
			setDraft(saved);
			setAdding(true);
		}
	}, [saved?.id]);
	if (!game) return null;
	if (!preset && !saved)
		return (
			<div class="panel">
				<h2>That dashboard is gone</h2>
				<p>It may have been deleted. Pick another from the left.</p>
			</div>
		);

	const base = `/games/${game.id}/dashboards`;
	const save = async () => {
		if (!draft) return;
		setBusy(true);
		try {
			await api(`${base}/${draft.id}`, { method: "PUT", body: draft });
			reloadDashboards();
			setDraft(null);
			setAdding(false);
		} finally {
			setBusy(false);
		}
	};
	const duplicate = async () => {
		const copy: Dashboard = {
			id: dashboardId(),
			name: `${(preset ?? saved)!.name} (mine)`,
			layout: (preset ?? saved)!.layout,
			position: dashboards.length,
		};
		await api(`${base}/${copy.id}`, { method: "PUT", body: copy });
		reloadDashboards();
		go(`#/g/${game.id}/d/${copy.id}`);
	};
	const saveTemplate = async () => {
		const from = (saved ?? preset)!;
		await api(`/templates/${dashboardId()}`, { method: "PUT", body: { name: from.name, layout: from.layout } });
		setNote(`Saved as a template: “${from.name}” can start a dashboard in any game.`);
	};
	const fromTemplate = async (t: Template) => {
		const made = dashboardId();
		await api(`${base}/${made}`, {
			method: "PUT",
			body: { name: t.name, layout: t.layout, position: dashboards.length },
		});
		reloadDashboards();
		go(`#/g/${game.id}/d/${made}`);
	};
	const toggle = (which: "share" | "templates") => setPanel(panel === which ? "" : which);
	const shared = (
		<>
			{saved && analyse && (
				<button type="button" class="btn quiet" aria-expanded={panel === "share"} onClick={() => toggle("share")}>
					Share link…
				</button>
			)}
			{templating && (
				<button type="button" class="btn quiet" onClick={saveTemplate}>
					Save as template
				</button>
			)}
			{analyse && (
				<button
					type="button"
					class="btn quiet"
					aria-expanded={panel === "templates"}
					onClick={() => toggle("templates")}
				>
					New from template
				</button>
			)}
		</>
	);
	const remove = async () => {
		if (!saved || !confirm(`Delete the dashboard “${saved.name}”?`)) return;
		await api(`${base}/${saved.id}`, { method: "DELETE" });
		reloadDashboards();
		go(`#/g/${game.id}/overview`);
	};
	const cur = draft ?? saved ?? preset!;
	const edit = (i: number) =>
		draft
			? {
					change: (s: WidgetSpec) => setDraft({ ...draft, layout: draft.layout.map((w, k) => (k === i ? s : w)) }),
					remove: () => setDraft({ ...draft, layout: draft.layout.filter((_, k) => k !== i) }),
					move: (by: number) => {
						const to = i + by;
						if (to < 0 || to >= draft.layout.length) return;
						const l = [...draft.layout];
						[l[i], l[to]] = [l[to], l[i]];
						setDraft({ ...draft, layout: l });
					},
					drop: (from: number) => {
						if (!Number.isInteger(from) || from === i) return;
						const l = [...draft.layout];
						const [w] = l.splice(from, 1);
						l.splice(i, 0, w);
						setDraft({ ...draft, layout: l });
					},
				}
			: undefined;

	return (
		<>
			<div class="head">
				<div>
					{draft ? (
						<input
							class="input"
							style={{ font: "640 26px var(--display)", width: "min(420px, 80vw)" }}
							value={draft.name}
							aria-label="Dashboard name"
							onInput={(e) => setDraft({ ...draft, name: e.currentTarget.value })}
						/>
					) : (
						<h1>{cur.name}</h1>
					)}
					<p class="sub">
						{preset
							? preset.about
							: draft
								? "Drag charts to reorder them. Use the arrows on a chart to move, resize or remove it."
								: "Your own dashboard."}
					</p>
				</div>
				<div class="actions">
					{viewer ? null : draft ? (
						<>
							<button type="button" class="btn" onClick={() => setAdding(true)}>
								<Icon name="plus" />
								Add a chart
							</button>
							<button
								type="button"
								class="btn quiet"
								onClick={() => {
									setDraft(null);
									setAdding(false);
								}}
							>
								Cancel
							</button>
							<button type="button" class="btn primary" disabled={busy} onClick={save}>
								Save dashboard
							</button>
						</>
					) : saved ? (
						<>
							<button type="button" class="btn" onClick={() => setDraft(saved)}>
								<Icon name="edit" />
								Edit
							</button>
							<button type="button" class="btn quiet" onClick={duplicate}>
								Duplicate
							</button>
							<button type="button" class="btn quiet danger" onClick={remove}>
								Delete
							</button>
							{shared}
						</>
					) : (
						<>
							<button type="button" class="btn" onClick={duplicate}>
								<Icon name="copy" />
								Duplicate to customise
							</button>
							{shared}
						</>
					)}
				</div>
			</div>
			{note && (
				<p class="note" role="status">
					{note}
				</p>
			)}
			{panel === "share" && saved && !draft && <SharePanel dashboard={saved} />}
			{panel === "templates" && !draft && <TemplatePicker onPick={(t) => void fromTemplate(t)} />}
			<FilterBar />
			{cur.layout.length ? (
				<div class={`sheet${draft ? " editing" : ""}`}>
					{cur.layout.map((spec, i) => (
						<Widget
							key={`${i}-${spec.metric}-${spec.dim ?? ""}-${spec.field ?? ""}-${spec.viz ?? ""}-${spec.event ?? ""}-${spec.segment ?? ""}`}
							spec={spec}
							index={i}
							edit={edit(i)}
						/>
					))}
				</div>
			) : (
				<div class="panel">
					<h2>An empty dashboard</h2>
					<p>
						Add your first chart: pick any metric, split it by platform, version or country, and choose how to draw it.
					</p>
					<button
						type="button"
						class="btn primary"
						style={{ marginTop: "12px" }}
						onClick={() => {
							setDraft(draft ?? saved!);
							setAdding(true);
						}}
					>
						<Icon name="plus" />
						Add a chart
					</button>
				</div>
			)}
			{adding && draft && (
				<AddChart
					onClose={() => setAdding(false)}
					onAdd={(s) => setDraft({ ...draft, layout: [...draft.layout, s] })}
				/>
			)}
		</>
	);
}

/** The order of the sidebar's dashboards and which are hidden from it, for everyone who sees the game. */
export function ArrangePage({ boards }: { boards: ArrangedDashboard[] }) {
	const { game, reloadDashboards } = useApp();
	// A draft is a change to one saved arrangement: it goes when a new one arrives, not before, so the rows don't jump
	// back while a save reaches the sidebar.
	const saved = JSON.stringify(boards);
	const [edited, setEdited] = useState<{ from: string; rows: ArrangedDashboard[] } | null>(null);
	const draft = edited?.from === saved ? edited.rows : null;
	const setDraft = (rows: ArrangedDashboard[]) => setEdited({ from: saved, rows });
	const [over, setOver] = useState("");
	const { busy, error: problem, run } = useChange();
	if (!game) return null;
	const rows = draft ?? boards;
	const move = (from: number, to: number) => {
		if (from < 0 || to < 0 || to >= rows.length || from === to) return;
		const next = [...rows];
		next.splice(to, 0, ...next.splice(from, 1));
		setDraft(next);
	};
	const save = async (list: ArrangedDashboard[]) => {
		await run(async () => {
			await api(`/games/${game.id}/dashboards`, {
				method: "PUT",
				body: { order: list.map((d) => d.id), hidden: list.filter((d) => d.hidden).map((d) => d.id) },
			});
			if (!list.length) setEdited(null);
			reloadDashboards();
		});
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>Arrange dashboards</h1>
					<p class="sub">
						The order in the sidebar, for everyone who sees this game. A hidden dashboard keeps its charts and still
						opens by its link and from search.
					</p>
				</div>
				<div class="actions">
					<button type="button" class="btn quiet" disabled={busy} onClick={() => save([])}>
						Use the default order
					</button>
					<button type="button" class="btn primary" disabled={busy || !draft} onClick={() => save(rows)}>
						Save
					</button>
				</div>
			</div>
			{problem && (
				<p class="err" role="alert">
					{problem}
				</p>
			)}
			<ol class="panel arrange">
				{rows.map((d, i) => (
					<li
						key={d.id}
						class={`${over === d.id ? "over" : ""}${d.hidden ? " off" : ""}`}
						draggable
						onDragStart={(e) => e.dataTransfer?.setData("text/plain", d.id)}
						onDragOver={(e) => {
							e.preventDefault();
							setOver(d.id);
						}}
						onDragLeave={() => setOver("")}
						onDrop={(e) => {
							e.preventDefault();
							setOver("");
							const dragged = e.dataTransfer?.getData("text/plain");
							move(
								rows.findIndex((r) => r.id === dragged),
								i,
							);
						}}
					>
						<Icon name={d.own ? "grid" : "chart"} />
						<b>{d.name}</b>
						<label>
							<input
								type="checkbox"
								aria-label={`Show ${d.name}`}
								checked={!d.hidden}
								onChange={(e) => {
									const hidden = !e.currentTarget.checked;
									setDraft(rows.map((r) => (r.id === d.id ? { ...r, hidden } : r)));
								}}
							/>{" "}
							Show
						</label>
						{([-1, 1] as const).map((by) => (
							<button
								key={by}
								type="button"
								class="tool"
								title={`Move ${d.name} ${by < 0 ? "up" : "down"}`}
								onClick={(e) => {
									const button = e.currentTarget;
									move(i, i + by);
									// The row moves in the page, which drops its focus: give it back, to press again.
									setTimeout(() => button.focus());
								}}
							>
								<Icon name={by < 0 ? "up" : "down"} />
							</button>
						))}
					</li>
				))}
			</ol>
		</>
	);
}

export async function newDashboard(gameId: string, position: number): Promise<string> {
	const id = dashboardId();
	await api(`/games/${gameId}/dashboards/${id}`, {
		method: "PUT",
		body: { name: "New dashboard", layout: [], position },
	});
	return id;
}

// --- a share link's view (#/s/<token>): one dashboard, read only, with no sidebar, account or editing

const noop = () => {};

export function SharedView() {
	// The public demo's /me names no games: a link opened there has nothing to show.
	const me = useApi<{ games?: string[] }>("/me");
	const id = me.data?.games?.[0] ?? null;
	const about = useApi<{
		id: string;
		name: string;
		meta: { platforms: string[]; money: string[]; reporting?: string | null };
	}>(id && `/games/${id}`);
	const boards = useApi<{ dashboards: Dashboard[] }>(id && `/games/${id}/dashboards`);
	const [filters, setF] = useState<Filters>(EVERYONE);
	const board = boards.data?.dashboards[0];
	useEffect(() => {
		document.title = about.data ? `${about.data.name} · Shared from Maywind` : "Maywind";
	}, [about.data?.name]);
	if (me.error || (me.data && !id) || about.error || boards.error || (boards.data && !board))
		return (
			<div class="shared">
				<div class="panel">
					<h2>This link no longer works</h2>
					<p>It was revoked or has expired, or its dashboard was deleted. Ask whoever sent it for a new one.</p>
				</div>
			</div>
		);
	if (!about.data || !board) return <div class="shared" />;
	// The link reads the game's name, platforms and currency only; the charts need nothing else of it.
	const game: Game = {
		id: about.data.id,
		name: about.data.name,
		public_key: null,
		previous_key: null,
		ingest_url: "",
		retention_days: null,
		meta: {
			platforms: about.data.meta.platforms,
			runtimes: [],
			countries: [],
			sources: [],
			events: [],
			stages: [],
			currencies: [],
			money: about.data.meta.money,
			reporting: about.data.meta.reporting ?? null,
			fields: {},
			versions: [],
			first_day: null,
			installs: 0,
		},
	};
	// Read only, like a visitor to the public demo: the filter bar offers the period and the platform.
	const app: App = {
		me: null,
		games: [],
		reloadGames: noop,
		game,
		reloadGame: about.reload,
		filters,
		setFilters: (f) => setF((old) => ({ ...old, ...f })),
		dashboards: [board],
		reloadDashboards: boards.reload,
		segments: [],
		reloadSegments: noop,
		segmentsLoaded: true,
		demoId: "",
		viewer: true,
		go: noop,
		theme: document.documentElement.dataset.theme ?? "light",
		toggleTheme: noop,
	};
	return (
		<AppCtx.Provider value={app}>
			<div class="shared">
				<div class="head">
					<div>
						<p class="sub">Shared from Maywind · {game.name}</p>
						<h1>{board.name}</h1>
					</div>
				</div>
				<FilterBar />
				<div class="sheet">
					{board.layout.map((spec, i) => (
						<Widget key={`${i}-${spec.metric}`} spec={spec} />
					))}
				</div>
			</div>
		</AppCtx.Provider>
	);
}

// --- live

type LiveEvent = {
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	platform: string;
	country: string | null;
	version: string;
	ts: number;
	session: string;
};
type LiveData = {
	now: number;
	active_installs: number;
	active_sessions: number;
	events: LiveEvent[];
	per_minute: { t: number; events: number; installs: number }[];
	stages: { name: string; n: number }[];
};

/** What an event says happened, in a few words: the Live page's feed and the Players page's steps. */
export const describe = (e: Pick<LiveEvent, "type" | "name" | "status" | "value">) => {
	switch (e.type) {
		case "session_start":
			return "started playing";
		case "session_end":
			return "stopped playing";
		case "progress":
			return `${e.status === "start" ? "started" : e.status === "complete" ? "completed" : "failed"} ${e.name}`;
		case "business":
			return `bought ${e.name}`;
		case "resource":
			return `${e.status === "source" ? "earned" : "spent"} ${fmt(e.value, "number")} ${e.name}`;
		case "ad":
			return `ad ${e.status} at ${e.name}`;
		case "error":
			return `error: ${e.name}`;
		default:
			return e.name ?? e.type;
	}
};

export function LivePage() {
	const { game, demoId, viewer } = useApp();
	const canvas = useRef<HTMLCanvasElement>(null);
	const field = useRef<ReturnType<typeof wind> | null>(null);
	const [data, setData] = useState<LiveData | null>(null);
	const [feed, setFeed] = useState<LiveEvent[]>([]);
	const [busy, setBusy] = useState(false);
	const funnel = useApi<{ rows: { stage: string }[] }>(game && `/games/${game.id}/metrics/funnel?${query(EVERYONE)}`);
	const stages = useMemo(() => (funnel.data?.rows.map((r) => r.stage) ?? []).slice(0, 14), [funnel.data]);
	const lanes = useRef<string[]>([]);
	lanes.current = stages;
	// Altitude: the first stage flies lowest, later stages higher. The bottom lane is everything that isn't progress.
	const laneY = (i: number, n: number) => 0.9 - ((i + 1) / (n + 1)) * 0.8;

	// Everyone seen in the last 45 seconds keeps a faint streak in the lane they are in, so the field shows where players are.
	const present = useRef(new Map<string, { lane: number; color: string; seen: number }>());
	useEffect(() => {
		if (!canvas.current) return;
		field.current = wind(canvas.current, 34);
		const beat = setInterval(() => {
			const n = lanes.current.length,
				now = Date.now();
			for (const [id, p] of present.current) {
				if (now - p.seen > 45000) present.current.delete(id);
				else
					field.current?.gust({
						y: p.lane >= 0 && n ? laneY(p.lane, n) : 0.95,
						color: p.color,
						quiet: true,
						delay: Math.random() * 2200,
					});
			}
		}, 2400);
		return () => {
			clearInterval(beat);
			field.current?.stop();
		};
	}, []);

	useEffect(() => {
		if (!game) return;
		let since = Date.now() - 20000,
			alive = true,
			timer = 0;
		const tick = async () => {
			try {
				const d = await api<LiveData>(`/games/${game.id}/live?since=${since}`);
				if (!alive) return;
				since = d.now;
				setData(d);
				if (d.events.length) setFeed((f) => [...d.events.slice().reverse(), ...f].slice(0, 40));
				const n = lanes.current.length;
				d.events.forEach((e, k) => {
					const delay = (k / Math.max(1, d.events.length)) * 2600;
					const color = platformColor(e.platform);
					const i = e.name ? lanes.current.indexOf(e.name) : -1;
					const here = present.current.get(e.session);
					if (e.type === "session_end") present.current.delete(e.session);
					else present.current.set(e.session, { lane: here?.lane ?? -1, color, seen: Date.now() });
					if (e.type === "progress" && i >= 0) {
						const next = Math.min(n - 1, i + 1);
						present.current.set(e.session, { lane: e.status === "complete" ? next : i, color, seen: Date.now() });
						if (e.status === "complete") field.current?.gust({ y: laneY(i, n), to: laneY(next, n), color, delay });
						else if (e.status === "fail")
							field.current?.gust({ y: laneY(i, n), color: "var(--down)", kind: "fall", delay });
						else field.current?.gust({ y: laneY(i, n), color, delay });
					} else if (e.type === "business")
						field.current?.gust({
							y: here && here.lane >= 0 ? laneY(here.lane, n) : 0.5,
							color: "var(--sun)",
							kind: "burst",
							delay,
						});
					else if (e.type === "error") field.current?.gust({ y: 0.95, color: "var(--down)", kind: "fall", delay });
					else if (e.type === "session_start")
						field.current?.gust({ y: 0.95, to: n ? laneY(0, n) : 0.6, color, delay });
				});
			} catch {
				/* keep polling */
			}
			timer = window.setTimeout(tick, 3000);
		};
		void tick();
		return () => {
			alive = false;
			clearTimeout(timer);
		};
	}, [game?.id]);

	if (!game) return null;
	const perMin = data?.per_minute ?? [];
	const lastMin = perMin.at(-2)?.events ?? 0;
	return (
		<>
			<div class="head">
				<div>
					<h1>Live</h1>
					<p class="sub">
						Every streak is a player. They climb a lane when they complete a stage and sink when they fail one. Colour
						is the platform.
					</p>
				</div>
				<div class="actions">
					{game.id === demoId && !viewer && (
						<button
							type="button"
							class="btn"
							disabled={busy}
							onClick={async () => {
								setBusy(true);
								try {
									await api(`/games/${game.id}/simulate`, { method: "POST" });
								} finally {
									setTimeout(() => setBusy(false), 4000);
								}
							}}
						>
							<Icon name="bolt" />
							{busy ? "Players arriving…" : "Send demo players"}
						</button>
					)}
				</div>
			</div>
			<div class="kpis">
				<div class="kpi">
					<span>Playing now</span>
					<b>{fmt(data?.active_installs ?? 0, "count")}</b>
					<span class="delta">active in the last 5 minutes</span>
				</div>
				<div class="kpi">
					<span>Sessions</span>
					<b>{fmt(data?.active_sessions ?? 0, "count")}</b>
					<span class="delta">open in the last 5 minutes</span>
				</div>
				<div class="kpi">
					<span>Events per minute</span>
					<b>{fmt(lastMin, "count")}</b>
					<span class="delta">in the last full minute</span>
				</div>
				<div class="kpi">
					<span>Last 30 minutes</span>
					<Spark values={perMin.map((m) => m.events)} width={170} height={38} />
					<span class="delta">events per minute</span>
				</div>
			</div>
			<div class="livewrap">
				<div class="field-wind">
					<canvas ref={canvas} role="img" aria-label="Live players flowing through the game's stages" />
					<div class="lanes">
						{stages.map((s, i) => (
							<span class="lane" key={s} style={{ top: `${laneY(i, stages.length) * 100}%` }}>
								{s}
								<i />
							</span>
						))}
						<span class="lane" style={{ top: "95%" }}>
							arriving
						</span>
					</div>
					<div class="legend" style={{ position: "absolute", right: "14px", top: "12px" }}>
						{game.meta.platforms.map((p) => (
							<span key={p}>
								<i class="key" style={{ background: platformColor(p) }} />
								{p}
							</span>
						))}
						<span>
							<i class="key" style={{ background: "var(--down)" }} />
							fail or error
						</span>
						<span>
							<i class="key box" style={{ background: "var(--sun)", borderRadius: "50%" }} />
							purchase
						</span>
					</div>
				</div>
				<div class="ticker">
					<h3>Just now</h3>
					<ol>
						{feed.map((e, i) => (
							<li key={`${e.ts}-${e.session}-${i}`}>
								<i
									style={{
										background:
											e.type === "error" || e.status === "fail"
												? "var(--down)"
												: e.type === "business"
													? "var(--sun)"
													: platformColor(e.platform),
									}}
								/>
								<span title={describe(e)}>{describe(e)}</span>
								<time>
									{e.country ?? ""} {ago(e.ts)}
								</time>
							</li>
						))}
						{!feed.length && (
							<li>
								<i />
								<span class="muted">Waiting for events…</span>
								<time />
							</li>
						)}
					</ol>
				</div>
			</div>
		</>
	);
}

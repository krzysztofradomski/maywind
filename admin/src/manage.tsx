// Games, remote config, experiments, setup and sign-in.
import { useEffect, useRef, useState } from "preact/hooks";
import { MAX_EVENTS, MAX_EXPERIMENTS, STATUS } from "../../sdk/wire.ts";
import { METRIC, type Unit } from "../../src/catalogue.ts";
import { EVENTS_RATE, MAX_AGE_MS, MAX_SKEW_MS, NAME_MAX } from "../../src/refusals.ts";
import { Spark } from "./charts.tsx";
import {
	ago,
	api,
	can,
	canAddGames,
	change,
	dayLabel,
	fmt,
	focusNow,
	type HealthReport,
	type PortfolioRow,
	portfolioTotals,
	principal,
	useApi,
	useApis,
	useApp,
} from "./lib.ts";
import { Code, Icon } from "./widgets.tsx";
import { wind } from "./wind.ts";

export function Login({ onDone }: { onDone: () => void }) {
	const [token, setToken] = useState("");
	const [tokenMode, setTokenMode] = useState(false);
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const canvas = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		if (!canvas.current) return;
		const w = wind(canvas.current, 46);
		return () => w.stop();
	}, []);
	return (
		<div class="login">
			<canvas ref={canvas} />
			<form
				onSubmit={async (e) => {
					e.preventDefault();
					try {
						await api("/login", { method: "POST", body: tokenMode ? { token } : { email, password } });
						onDone();
					} catch (err) {
						setError((err as Error).message);
					}
				}}
			>
				<h1>Maywind</h1>
				{tokenMode ? (
					<p class="muted">Sign in with the admin token you chose when you deployed (the ADMIN_TOKEN secret).</p>
				) : (
					<p class="muted">Sign in with your email and password.</p>
				)}
				{tokenMode ? (
					<label class="field">
						<span>Admin token</span>
						<input
							class="input"
							type="password"
							autocomplete="current-password"
							value={token}
							onInput={(e) => setToken(e.currentTarget.value)}
							ref={focusNow}
						/>
					</label>
				) : (
					<>
						<label class="field">
							<span>Email</span>
							<input
								class="input"
								type="email"
								autocomplete="username"
								required
								value={email}
								onInput={(e) => setEmail(e.currentTarget.value)}
								ref={focusNow}
							/>
						</label>
						<label class="field">
							<span>Password</span>
							<input
								class="input"
								type="password"
								autocomplete="current-password"
								required
								value={password}
								onInput={(e) => setPassword(e.currentTarget.value)}
							/>
						</label>
					</>
				)}
				<button
					type="button"
					class="btn"
					onClick={() => {
						setTokenMode(!tokenMode);
						setError("");
					}}
				>
					{tokenMode ? "Use email and password instead" : "Use the admin token instead"}
				</button>
				{error && (
					<p class="err" role="alert">
						{error}
					</p>
				)}
				<button type="submit" class="btn primary" style={{ justifyContent: "center" }}>
					Sign in
				</button>
			</form>
		</div>
	);
}

export function GamesPage() {
	const { games, reloadGames, go, demoId, me } = useApp();
	const [name, setName] = useState("");
	const [error, setError] = useState("");
	const [demo, setDemo] = useState<number | null>(null);
	const create = async (e: Event) => {
		e.preventDefault();
		try {
			const g = await api<{ id: string }>("/games", { method: "POST", body: { name } });
			reloadGames();
			go(`#/g/${g.id}/setup`);
		} catch (err) {
			setError((err as Error).message);
		}
	};
	const loadDemo = async () => {
		setError("");
		try {
			for (let part = 0; ; part++) {
				setDemo(part);
				const r = await api<{ done: boolean; parts: number }>("/demo", { method: "POST", body: { part } });
				setDemo(part + 1);
				if (r.done) break;
			}
			reloadGames();
			go(`#/g/${demoId}/overview`);
		} catch (err) {
			setError((err as Error).message);
		}
		setDemo(null);
	};
	const hasDemo = games.some((g) => g.id === demoId);
	return (
		<>
			<div class="head">
				<div>
					<h1>Your games</h1>
					<p class="sub">
						One Maywind serves every game you make. Each game has its own key, dashboards and remote config.
					</p>
				</div>
			</div>
			<PortfolioTable />
			{me && (canAddGames(principal(me)) || can(principal(me), "manage_games", demoId)) && (
				<div class="two" style={{ marginTop: "18px" }}>
					{canAddGames(principal(me)) && (
						<form class="panel stack" onSubmit={create}>
							<div>
								<h2>Add a game</h2>
								<p>You get a key and the code to paste into the game.</p>
							</div>
							<div class="row">
								<input
									class="input grow"
									placeholder="Game name"
									value={name}
									onInput={(e) => setName(e.currentTarget.value)}
									required
									maxLength={80}
								/>
								<button type="submit" class="btn primary">
									<Icon name="plus" />
									Add game
								</button>
							</div>
						</form>
					)}
					{can(principal(me), "manage_games", demoId) && (
						<div class="panel stack">
							<div>
								<h2>{hasDemo ? "Reset the demo game" : "Look around with a demo game"}</h2>
								<p>
									Loads “Paper Kites”, a made-up game with 90 days of players, purchases, errors and an A/B test, so
									every dashboard has something to show. It is kept apart from your real games and you can delete it at
									any time.
								</p>
							</div>
							{demo !== null ? (
								<div class="bar">
									<i style={{ width: `${(demo / 12) * 100}%` }} />
								</div>
							) : (
								<button type="button" class="btn" style={{ justifySelf: "start" }} onClick={loadDemo}>
									<Icon name="bolt" />
									{hasDemo ? "Reload demo data" : "Load the demo game"}
								</button>
							)}
						</div>
					)}
				</div>
			)}
			{error && (
				<p class="note bad" style={{ marginTop: "14px" }}>
					{error}
				</p>
			)}
		</>
	);
}

// What the Portfolio shows of each game: the catalogue's metric under a short heading, and whether its Total adds up.
const PORTFOLIO_COLUMNS: { key: string; label: string; unit: Unit; total?: "dau" | "new_installs" | "sessions" }[] = [
	{ key: "dau", label: "Daily active", unit: "count", total: "dau" },
	{ key: "new_installs", label: "New installs", unit: "count", total: "new_installs" },
	{ key: "d1", label: "Day 1", unit: "percent" },
	{ key: "d7", label: "Day 7", unit: "percent" },
	{ key: "sessions", label: "Sessions", unit: "count", total: "sessions" },
	{ key: "revenue", label: "Revenue", unit: "money" },
	{ key: "error_free_sessions", label: "Error-free", unit: "percent" },
];

function Figure(p: { now: number | null; before: number | null; id: string; unit: Unit; currency: string }) {
	const moved = change(p.now, p.before, p.unit, METRIC[p.id]?.good ?? "up");
	return (
		<>
			<div>{fmt(p.now, p.unit, p.currency)}</div>
			<span class={`delta ${moved.tone}`}>
				<i>{moved.text}</i>
			</span>
		</>
	);
}

// Every game the viewer sees, side by side: the period's headline numbers against the period before, coloured by which
// way is good news for each metric. The Total row adds counts up; revenue adds up per currency, never across them.
// The games and their sparklines come from the games list; each game's figures are a request of their own (R3-24), so
// no request reads more than one game's summary however many games there are.
// ponytail: revenue sorts by its raw number, so two currencies compare as if equal; phase 6 converts them.
function PortfolioTable() {
	const { games } = useApp();
	const [days, setDays] = useState<7 | 30>(7);
	const { data: figures, error } = useApis<PortfolioRow>(games.map((g) => `/games/${g.id}/portfolio?days=${days}`));
	const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
	if (error)
		return (
			<p class="note bad" role="alert">
				{error}
			</p>
		);
	if (games.length && !figures) return <p class="muted">Loading…</p>;
	const week = new Map(games.map((g) => [g.id, g.week]));
	const data = { games: figures ?? [], totals: portfolioTotals(figures ?? []) };
	const value = (g: PortfolioRow, key: string) => (key === "name" ? g.name : g.current[key]);
	const rows = sort
		? [...data.games].sort((a, b) => {
				const [x, y] = [value(a, sort.key), value(b, sort.key)];
				// A game with no figure goes last whichever way it is sorted.
				if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
				if (y === null || y === undefined) return -1;
				return (typeof x === "string" ? x.localeCompare(String(y)) : Number(x) - Number(y)) * sort.dir;
			})
		: data.games;
	const head = (key: string, label: string, first: 1 | -1, cls = "") => (
		<th class={cls} aria-sort={sort?.key === key ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
			<button
				type="button"
				title={METRIC[key]?.title}
				onClick={() => setSort((s) => ({ key, dir: s?.key === key ? (s.dir === 1 ? -1 : 1) : first }))}
			>
				{label}
			</button>
		</th>
	);
	return (
		<div class="stack">
			{/* biome-ignore lint/a11y/useSemanticElements: a fieldset brings a border and legend this one-line control does not want */}
			<div class="seg" role="group" aria-label="Period">
				{([7, 30] as const).map((d) => (
					<button type="button" key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
						{d} days
					</button>
				))}
			</div>
			<div class="panel">
				<div class="tablewrap">
					<table class="data portfolio" aria-label="Every game">
						<thead>
							<tr>
								{head("name", "Game", 1, "text")}
								{PORTFOLIO_COLUMNS.map((c) => head(c.key, c.label, -1))}
								<th>Last 7 days</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((g) => (
								<tr key={g.id}>
									<td class="text">
										<a href={`#/g/${g.id}/overview`}>{g.name}</a>
									</td>
									{PORTFOLIO_COLUMNS.map((c) => (
										<td key={c.key}>
											<Figure
												now={g.current[c.key]}
												before={g.previous[c.key]}
												id={c.key}
												unit={c.unit}
												currency={g.currency}
											/>
										</td>
									))}
									<td>
										<Spark values={week.get(g.id) ?? []} width={110} height={28} />
									</td>
								</tr>
							))}
						</tbody>
						<tfoot>
							<tr>
								<td class="text">Total</td>
								{PORTFOLIO_COLUMNS.map((c) => (
									<td key={c.key}>
										{c.total ? (
											<Figure
												now={data.totals[c.total].current}
												before={data.totals[c.total].previous}
												id={c.key}
												unit={c.unit}
												currency="USD"
											/>
										) : c.key === "revenue" && data.totals.revenue.length ? (
											data.totals.revenue.map((r) => (
												<Figure
													key={r.currency}
													now={r.current}
													before={r.previous}
													id="revenue"
													unit="money"
													currency={r.currency}
												/>
											))
										) : (
											"–"
										)}
									</td>
								))}
								<td />
							</tr>
						</tfoot>
					</table>
				</div>
			</div>
		</div>
	);
}

// --- remote config

type Value = string | number | boolean | null | object;
type ConfigData = {
	version: number;
	values: Record<string, Value>;
	history: { version: number; note: string | null; published_at: number; values: Record<string, Value> }[];
};
type Entry = { key: string; type: "number" | "text" | "switch" | "json"; raw: string };

const toEntry = (key: string, v: Value): Entry =>
	typeof v === "number"
		? { key, type: "number", raw: String(v) }
		: typeof v === "boolean"
			? { key, type: "switch", raw: String(v) }
			: typeof v === "string"
				? { key, type: "text", raw: v }
				: { key, type: "json", raw: JSON.stringify(v) };
function fromEntry(e: Entry): Value {
	if (e.type === "number") {
		const n = Number(e.raw);
		if (e.raw.trim() === "" || !Number.isFinite(n)) throw new Error(`“${e.key}” needs a number.`);
		return n;
	}
	if (e.type === "switch") return e.raw === "true";
	if (e.type === "json") {
		try {
			return JSON.parse(e.raw);
		} catch {
			throw new Error(`“${e.key}” is not valid JSON.`);
		}
	}
	return e.raw;
}

export function ConfigPage() {
	const { game } = useApp();
	const { data, reload } = useApi<ConfigData>(game && `/games/${game.id}/config`);
	const [rows, setRows] = useState<Entry[]>([]);
	const [note, setNote] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (data) setRows(Object.entries(data.values).map(([k, v]) => toEntry(k, v)));
	}, [data]);
	if (!game || !data) return null;

	const live = data.values;
	const changed = (e: Entry) => {
		try {
			return !Object.hasOwn(live, e.key) || JSON.stringify(fromEntry(e)) !== JSON.stringify(live[e.key]);
		} catch {
			return true;
		}
	};
	const removed = Object.keys(live).filter((k) => !rows.some((r) => r.key === k));
	const dirty = rows.some(changed) || removed.length > 0;
	const set = (i: number, patch: Partial<Entry>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
	const publish = async () => {
		setError("");
		setBusy(true);
		try {
			const values: Record<string, Value> = {};
			for (const r of rows) {
				if (!r.key.trim()) throw new Error("Every setting needs a name.");
				values[r.key.trim()] = fromEntry(r);
			}
			await api(`/games/${game.id}/config`, {
				method: "PUT",
				body: { values, note: note || null, expected_version: data.version },
			});
			setNote("");
			reload();
		} catch (err) {
			setError((err as Error).message);
		}
		setBusy(false);
	};

	return (
		<>
			<div class="head">
				<div>
					<h1>Remote config</h1>
					<p class="sub">
						Settings your game downloads when it starts. Change a number here and players get it on their next launch,
						with no new build and no store review.
					</p>
				</div>
				<div class="actions">
					<span class="pill">{data.version ? `Version ${data.version} is live` : "Nothing published yet"}</span>
				</div>
			</div>
			<div class="two">
				<div class="panel stack">
					<table class="cfg">
						<tbody>
							{rows.map((r, i) => (
								<tr key={i} class={changed(r) ? "changed" : ""}>
									<td style={{ width: "36%" }}>
										<input
											class="input mono"
											style={{ width: "100%" }}
											aria-label="Setting name"
											placeholder="setting_name"
											value={r.key}
											onInput={(e) => set(i, { key: e.currentTarget.value })}
										/>
									</td>
									<td style={{ width: "104px" }}>
										<select
											class="select"
											aria-label="Type"
											value={r.type}
											onChange={(e) =>
												set(i, {
													type: e.currentTarget.value as Entry["type"],
													raw:
														e.currentTarget.value === "switch"
															? "true"
															: e.currentTarget.value === "json"
																? "{}"
																: e.currentTarget.value === "number"
																	? "0"
																	: "",
												})
											}
										>
											<option value="number">Number</option>
											<option value="text">Text</option>
											<option value="switch">On / off</option>
											<option value="json">JSON</option>
										</select>
									</td>
									<td>
										{r.type === "switch" ? (
											<label class="switch" style={{ padding: "7px 0" }}>
												<input
													type="checkbox"
													checked={r.raw === "true"}
													onChange={(e) => set(i, { raw: String(e.currentTarget.checked) })}
												/>{" "}
												{r.raw === "true" ? "On" : "Off"}
											</label>
										) : r.type === "json" ? (
											<textarea
												class="textarea"
												rows={2}
												aria-label="Value"
												value={r.raw}
												onInput={(e) => set(i, { raw: e.currentTarget.value })}
											/>
										) : (
											<input
												class="input"
												style={{ width: "100%" }}
												aria-label="Value"
												inputMode={r.type === "number" ? "decimal" : "text"}
												value={r.raw}
												onInput={(e) => set(i, { raw: e.currentTarget.value })}
											/>
										)}
									</td>
									<td style={{ width: "30px" }}>
										<button
											type="button"
											class="tool"
											title="Remove this setting"
											onClick={() => setRows(rows.filter((_, k) => k !== i))}
										>
											<Icon name="x" />
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
					{!rows.length && (
						<p class="muted">
							No settings yet. Add one, for example <code>level6_wind_speed</code> = 1.
						</p>
					)}
					<div class="row">
						<button type="button" class="btn" onClick={() => setRows([...rows, { key: "", type: "number", raw: "0" }])}>
							<Icon name="plus" />
							Add a setting
						</button>
					</div>
					{dirty && (
						<div class="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: "14px" }}>
							<p class="muted">
								{rows.filter(changed).length + removed.length} change
								{rows.filter(changed).length + removed.length === 1 ? "" : "s"} not published yet
								{removed.length ? ` (removing ${removed.join(", ")})` : ""}.
							</p>
							<div class="row">
								<input
									class="input grow"
									placeholder="What changed and why (optional)"
									value={note}
									maxLength={200}
									onInput={(e) => setNote(e.currentTarget.value)}
								/>
								<button
									type="button"
									class="btn quiet"
									onClick={() => setRows(Object.entries(live).map(([k, v]) => toEntry(k, v)))}
								>
									Discard
								</button>
								<button type="button" class="btn primary" disabled={busy} onClick={publish}>
									Publish version {data.version + 1}
								</button>
							</div>
						</div>
					)}
					{error && (
						<p class="note bad" style={{ margin: 0 }}>
							{error}
						</p>
					)}
				</div>
				<div class="stack">
					<div class="panel stack">
						<div>
							<h2>Read it in the game</h2>
							<p>Always pass a fallback: it is used offline and before the first download.</p>
						</div>
						<Code
							text={`const speed = maywind.config("${rows[0]?.key || "level6_wind_speed"}", 1);\n\n// run again whenever fresh values arrive\nmaywind.onConfig(() => applySettings());`}
						/>
					</div>
					<div class="panel stack">
						<div>
							<h2>Earlier versions</h2>
							<p>Restoring loads a version into the editor. Nothing changes for players until you publish.</p>
						</div>
						{data.history.map((h) => (
							<div class="row" key={h.version}>
								<span class="grow">
									<b>Version {h.version}</b>{" "}
									<span class="muted">
										{ago(h.published_at)} ago{h.note ? `: ${h.note}` : ""}
									</span>
								</span>
								{h.version !== data.version && (
									<button
										type="button"
										class="btn small"
										onClick={() => setRows(Object.entries(h.values).map(([k, v]) => toEntry(k, v)))}
									>
										Restore
									</button>
								)}
							</div>
						))}
						{!data.history.length && <p class="muted">Published versions appear here.</p>}
					</div>
				</div>
			</div>
		</>
	);
}

// --- experiments

type Count = { n: number; of: number };
type Result = {
	variant: string;
	installs: number;
	d1: Count;
	d7: Count;
	goal: Count;
	payers: Count;
	sessions_per_install: number;
	revenue_per_install: number;
	stages_per_install: number;
};
type Experiment = {
	id: string;
	name: string;
	status: "draft" | "running" | "stopped";
	goal: string | null;
	started_at: number | null;
	variants: { name: string; weight: number; values: Record<string, Value> }[];
	results: Result[];
};

// Two-proportion z-test: how sure can we be that this variant's rate differs from the first variant's?
function confidence(a: Count, b: Count): number | null {
	if (a.of < 30 || b.of < 30) return null;
	const p1 = a.n / a.of,
		p2 = b.n / b.of,
		p = (a.n + b.n) / (a.of + b.of);
	const se = Math.sqrt(p * (1 - p) * (1 / a.of + 1 / b.of));
	if (!se) return null;
	const z = Math.abs(p2 - p1) / se;
	// normal CDF approximation (Abramowitz and Stegun 26.2.17)
	const t = 1 / (1 + 0.2316419 * z);
	const tail =
		0.3989423 *
		Math.exp((-z * z) / 2) *
		t *
		(0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
	return 1 - 2 * tail;
}

function Rate({ c, base }: { c: Count; base?: Count }) {
	const rate = c.of ? (c.n / c.of) * 100 : null;
	const conf = base && confidence(base, c);
	const lift = base?.of && c.of ? rate! - (base.n / base.of) * 100 : null;
	return (
		<td>
			{fmt(rate, "percent")}{" "}
			<span class="muted">
				({c.n}/{c.of})
			</span>
			{lift !== null && (
				<div class="delta" style={{ justifyContent: "flex-end" }}>
					{conf === null || conf === undefined ? (
						"too few players yet"
					) : conf >= 0.95 ? (
						<>
							<i style={{ color: lift > 0 ? "var(--up)" : "var(--down)" }}>
								{lift > 0 ? "+" : ""}
								{lift.toFixed(1)} pts
							</i>
							<span>{Math.round(conf * 100)}% sure</span>
						</>
					) : (
						"no clear difference yet"
					)}
				</div>
			)}
		</td>
	);
}

const BLANK = {
	id: "",
	name: "",
	goal: "",
	variants:
		'[\n  { "name": "control", "weight": 1, "values": {} },\n  { "name": "variant_b", "weight": 1, "values": { "setting_name": 2 } }\n]',
};

export function ExperimentsPage() {
	const { game } = useApp();
	const { data, reload } = useApi<{ experiments: Experiment[] }>(game && `/games/${game.id}/experiments`);
	const [form, setForm] = useState<typeof BLANK | null>(null);
	const [error, setError] = useState("");
	if (!game) return null;
	const put = async (body: Record<string, unknown>) => {
		setError("");
		try {
			await api(`/games/${game.id}/experiments`, { method: "PUT", body });
			setForm(null);
			reload();
		} catch (err) {
			setError((err as Error).message);
		}
	};
	const save = (e: Event) => {
		e.preventDefault();
		try {
			void put({
				id: form!.id,
				name: form!.name || form!.id,
				goal: form!.goal || null,
				status: "draft",
				variants: JSON.parse(form!.variants),
			});
		} catch {
			setError("Variants must be valid JSON.");
		}
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>A/B tests</h1>
					<p class="sub">
						Give some players different remote config values and see which group plays longer, comes back more or buys
						more. Players are split inside the game, at random, and stay in their group.
					</p>
				</div>
				<div class="actions">
					<button type="button" class="btn primary" onClick={() => setForm(BLANK)}>
						<Icon name="plus" />
						New test
					</button>
				</div>
			</div>
			{error && <p class="note bad">{error}</p>}
			{form && (
				<form class="panel stack" style={{ marginBottom: "18px" }} onSubmit={save}>
					<h2>New test</h2>
					<div class="two">
						<label class="field">
							<span>Id, used in code: maywind.variant("…")</span>
							<input
								class="input mono"
								required
								pattern="[A-Za-z0-9_.:/-]{1,64}"
								placeholder="level6_difficulty"
								value={form.id}
								onInput={(e) => setForm({ ...form, id: e.currentTarget.value })}
							/>
						</label>
						<label class="field">
							<span>The question you are asking</span>
							<input
								class="input"
								placeholder="Is level 6 too hard?"
								value={form.name}
								onInput={(e) => setForm({ ...form, name: e.currentTarget.value })}
							/>
						</label>
					</div>
					<label class="field">
						<span>Goal: a custom event that counts as success (optional)</span>
						<input
							class="input"
							list="mw-goal"
							placeholder="shop:buy"
							value={form.goal}
							onInput={(e) => setForm({ ...form, goal: e.currentTarget.value })}
						/>
						<datalist id="mw-goal">
							{game.meta.events.map((n) => (
								<option key={n} value={n} />
							))}
						</datalist>
					</label>
					<label class="field">
						<span>Variants: each overrides remote config values for its group. Weight 1 and 1 is a 50/50 split.</span>
						<textarea
							class="textarea"
							rows={5}
							value={form.variants}
							onInput={(e) => setForm({ ...form, variants: e.currentTarget.value })}
						/>
					</label>
					<div class="row">
						<button type="submit" class="btn primary">
							Save as draft
						</button>
						<button type="button" class="btn quiet" onClick={() => setForm(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}
			<div class="stack">
				{data?.experiments.map((x) => (
					<div class="panel stack" key={x.id}>
						<div class="row">
							<div class="grow">
								<h2>{x.name}</h2>
								<span class="muted mono">{x.id}</span>
							</div>
							<span class={`pill${x.status === "running" ? " live" : " off"}`}>
								{x.status === "running" && <i class="pulse" />}
								{x.status === "running"
									? `Running for ${ago(x.started_at ?? Date.now())}`
									: x.status === "draft"
										? "Draft"
										: "Stopped"}
							</span>
							{x.status !== "running" && (
								<button type="button" class="btn small" onClick={() => put({ ...x, status: "running" })}>
									Start
								</button>
							)}
							{x.status === "running" && (
								<button type="button" class="btn small" onClick={() => put({ ...x, status: "stopped" })}>
									Stop
								</button>
							)}
							<button
								type="button"
								class="btn small quiet danger"
								onClick={async () => {
									if (confirm(`Delete the test “${x.name}” and its results?`)) {
										await api(`/games/${game.id}/experiments/${x.id}`, { method: "DELETE" });
										reload();
									}
								}}
							>
								Delete
							</button>
						</div>
						<div class="tablewrap" style={{ margin: "0 -22px" }}>
							<table class="data">
								<thead>
									<tr>
										<th class="text">Group</th>
										<th class="text">Gets</th>
										<th>Players</th>
										<th>Came back next day</th>
										<th>Came back on day 7</th>
										{x.goal && <th>Did {x.goal}</th>}
										<th>Bought something</th>
										<th>Sessions each</th>
										<th>Revenue each</th>
									</tr>
								</thead>
								<tbody>
									{x.variants.map((v, i) => {
										const r = x.results.find((y) => y.variant === v.name);
										const base = i > 0 ? x.results.find((y) => y.variant === x.variants[0].name) : undefined;
										const none = { n: 0, of: 0 };
										return (
											<tr key={v.name}>
												<td class="text">
													<b>{v.name}</b>
												</td>
												<td class="text mono">
													{Object.keys(v.values).length
														? Object.entries(v.values)
																.map(([k, val]) => `${k} = ${JSON.stringify(val)}`)
																.join(", ")
														: "the normal settings"}
												</td>
												<td>{fmt(r?.installs ?? 0, "count")}</td>
												<Rate c={r?.d1 ?? none} base={base?.d1} />
												<Rate c={r?.d7 ?? none} base={base?.d7} />
												{x.goal && <Rate c={r?.goal ?? none} base={base?.goal} />}
												<Rate c={r?.payers ?? none} base={base?.payers} />
												<td>{fmt(r?.sessions_per_install ?? 0, "number")}</td>
												<td>{fmt(r?.revenue_per_install ?? 0, "money", game.meta.money[0])}</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					</div>
				))}
				{data && !data.experiments.length && !form && (
					<div class="panel">
						<h2>No tests yet</h2>
						<p>
							A test needs at least one remote config setting to vary. For example, try two values of a difficulty
							number and see which group comes back the next day.
						</p>
					</div>
				)}
			</div>
		</>
	);
}

// --- integration health

const HEALTH_REFRESH_MS = 5000;

// One line of advice for each reason the Worker counts a refusal under (what `problem()` and `validate` say).
const NAME_RULE = `Names use letters, digits and _ . : / - only, up to ${NAME_MAX} characters: no spaces.`;
// Every status each type takes, from the contract: "progress start, complete or fail; ...".
const STATUSES = Object.entries(STATUS)
	.map(([type, all]) => `${type} ${all.slice(0, -1).join(", ")} or ${all.at(-1)}`)
	.join("; ");
const DAYS = MAX_AGE_MS / 86400000;
const HOURS = MAX_SKEW_MS / 3600000;
const FIXES: Record<string, string> = {
	"bad event type":
		"Send only the events the SDK has calls for, and update the SDK if you call it through your own wrapper.",
	"bad name": NAME_RULE,
	"bad item": NAME_RULE,
	"bad field name": NAME_RULE,
	"bad status": `Use the status the call documents: ${STATUSES}.`,
	"bad value": "A value must be a finite number: check for NaN or Infinity.",
	"bad n": "Event numbers come from the SDK: update it instead of numbering events yourself.",
	"bad error message": "Pass a message to error(): it can't be empty.",
	"detail is only for errors": "Only error() takes a stack trace or other detail.",
	"bad detail": "The detail of an error is text.",
	"business needs a value >= 0": "A purchase's price is zero or more.",
	"business needs an ISO 4217 currency": "Give the currency as three capital letters, like USD.",
	"resource needs a value > 0": "Earning or spending takes an amount above zero.",
	"perf needs a value >= 0": "A measurement is zero or more.",
	"too many fields": "Send fewer custom fields with the event.",
	"bad field value": "A field is text, a number or true/false, not a list or an object.",
	"old timestamp": `These events are over ${DAYS} days old: a device that was offline for weeks. They are dropped, as intended.`,
	"too far in the future": `The device's clock is more than ${HOURS} ${HOURS === 1 ? "hour" : "hours"} ahead. Nothing to fix in the game; it is the player's clock.`,
	"rate limited": `The game sent over ${EVENTS_RATE.limit.toLocaleString("en")} requests in ${EVENTS_RATE.period} seconds. Send fewer, larger batches: the SDK does this itself.`,
	"key mismatch": "The key in the address and the key in the body differ. Use the SDK, which sends one key.",
	"bad ts": "An event's time is whole milliseconds since 1970. The SDK stamps it; don't pass your own.",
	[`events must be 1-${MAX_EVENTS} items`]: `A batch carries 1 to ${MAX_EVENTS} events. The SDK splits them itself; don't send your own batches.`,
	[`ab: at most ${MAX_EXPERIMENTS} experiments`]: `A batch reports at most ${MAX_EXPERIMENTS} experiments: run fewer at once.`,
	"bad install": "The install id is 8 to 64 letters, digits, _ or -. The SDK makes it; don't pass your own.",
	"bad session": "The session id is 8 to 64 letters, digits, _ or -. The SDK makes it; don't pass your own.",
	"bad platform": "Use one of ios, android, windows, macos, linux, tvos, visionos or other.",
	"bad runtime": "The runtime is browser or app.",
	"bad version": "The game's version is up to 32 letters, digits and . _ + -.",
	"bad ab": "Tell the SDK about experiments through its calls: names use the same rule as events.",
	"bad event": "Each event is an object.",
};
const GENERIC_FIX = "Update the SDK and compare the sample with what the SDK sends.";

// 1.10.0 is newer than 1.9.0: compare the parts as numbers.
const older = (have: string, latest: string) => {
	const a = have.split(".").map((p) => Number.parseInt(p, 10) || 0);
	const b = latest.split(".").map((p) => Number.parseInt(p, 10) || 0);
	for (let i = 0; i < Math.max(a.length, b.length); i++)
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
	return false;
};

const batches = (n: number) => `${fmt(n, "count")} ${n === 1 ? "batch" : "batches"}`;
const cut = (s: string | null, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : (s ?? ""));

function HealthCard({ gameId }: { gameId: string }) {
	const [open, setOpen] = useState(false);
	const [hidden, setHidden] = useState(document.hidden);
	useEffect(() => {
		const onChange = () => setHidden(document.hidden);
		document.addEventListener("visibilitychange", onChange);
		return () => document.removeEventListener("visibilitychange", onChange);
	}, []);
	// Closed or in a hidden tab, nothing is fetched: the request and its timer only run while someone can see them.
	const { data: h, error } = useApi<HealthReport>(
		open && !hidden ? `/games/${gameId}/health` : null,
		HEALTH_REFRESH_MS,
	);

	const seen = (...types: string[]) => {
		const times = types.flatMap((t) => h?.last_event[t] ?? []);
		return times.length ? `last seen ${ago(Math.max(...times))} ago` : null;
	};
	// SDK rows are counted by day, so the last sighting is a day.
	const sdkDay = h?.sdks
		.map((s) => s.last_day)
		.sort()
		.at(-1);
	const checks: [string, string | null][] = [
		["Events", seen(...Object.keys(h?.last_event ?? {}))],
		["Sessions", seen("session_start")],
		["Progress", seen("progress")],
		["Purchases", seen("business")],
		["Errors", seen("error")],
		["SDK and version", sdkDay ? `${h?.sdks.map((s) => s.sdk).join(", ")}, last seen ${dayLabel(sdkDay)}` : null],
	];
	const refusals = new Map<string, { n: number; sample: string | null; day: string }>();
	for (const c of h?.counts ?? []) {
		if (c.reason === "ok") continue;
		const was = refusals.get(c.reason);
		refusals.set(c.reason, { n: (was?.n ?? 0) + c.n, sample: c.sample ?? was?.sample ?? null, day: c.day });
	}
	const accepted = (h?.counts ?? []).filter((c) => c.reason === "ok").reduce((t, c) => t + c.n, 0);

	return (
		<div class="panel stack health">
			<div class="row">
				<div class="grow">
					<h2>Health</h2>
					<p class="muted">
						What has reached Maywind, what was turned away and why, and the latest events as they arrive.
					</p>
				</div>
				<button type="button" class="btn quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
					{open ? "Hide health" : "Show health"}
				</button>
			</div>
			{open && error && !h && <p class="muted">Couldn’t load the health report: {error}</p>}
			{open && h && (
				<>
					<ul class="steps" aria-label="Checklist">
						{checks.map(([label, seenText]) => (
							<li key={label} class={seenText ? "done" : ""}>
								<span>
									<b>{label}</b> <span class="muted">{seenText ?? "not seen yet"}</span>
								</span>
							</li>
						))}
					</ul>
					<div class="stack">
						<h3>Turned away, last 7 days</h3>
						{refusals.size === 0 && (
							<p class="muted">Nothing was refused{accepted ? ` (${batches(accepted)} accepted)` : ""}.</p>
						)}
						{[...refusals].map(([reason, r]) => (
							<div key={reason} class="refusal stack" data-reason={reason}>
								<div>
									<b>{reason}</b>{" "}
									<span class="muted">
										{batches(r.n)}, latest {dayLabel(r.day)}
									</span>
								</div>
								<span class="fix">{FIXES[reason] ?? GENERIC_FIX}</span>
								{r.sample && <pre>{r.sample}</pre>}
							</div>
						))}
					</div>
					<div class="stack">
						<h3>SDK versions</h3>
						{h.sdks.length === 0 && <p class="muted">No batch has said which SDK sent it yet.</p>}
						{h.sdks.map((s) => {
							const [name, version = ""] = s.sdk.split("/");
							return (
								<div key={s.sdk}>
									<b>{s.sdk}</b>{" "}
									<span class="muted">
										{batches(s.n)}, last {dayLabel(s.last_day)}
									</span>
									{name === "ts" && older(version, h.latest_ts_sdk) && (
										<span class="pill"> a newer version is available ({h.latest_ts_sdk})</span>
									)}
								</div>
							);
						})}
						{h.sdks_more > 0 && <p class="muted">and {h.sdks_more} more</p>}
					</div>
					<div class="stack">
						<h3>Event inspector</h3>
						<p class="muted">The last {h.events.length} events, refreshed every 5 seconds while this is open.</p>
						<div class="tablewrap">
							<table class="data">
								<thead>
									<tr>
										<th class="text">When</th>
										<th class="text">Type</th>
										<th class="text">Name</th>
										<th class="text">Status</th>
										<th>Value</th>
										<th class="text">Fields</th>
										<th class="text">Detail</th>
										<th class="text">Platform</th>
										<th class="text">Version</th>
									</tr>
								</thead>
								<tbody>
									{h.events.map((e, i) => (
										<tr key={i}>
											<td class="text">{ago(e.ts)} ago</td>
											<td class="text">{e.type}</td>
											<td class="text">{cut(e.name, 80)}</td>
											<td class="text">{e.status ?? ""}</td>
											<td>{e.value ?? ""}</td>
											<td class="text">{cut(e.fields, 120)}</td>
											<td class="text">{cut(e.detail, 120)}</td>
											<td class="text">{e.platform}</td>
											<td class="text">{e.version}</td>
										</tr>
									))}
									{!h.events.length && (
										<tr>
											<td class="text" colSpan={9}>
												No events yet.
											</td>
										</tr>
									)}
								</tbody>
							</table>
						</div>
					</div>
				</>
			)}
		</div>
	);
}

// --- setup

export function SetupPage() {
	const { game, reloadGame, reloadGames, go, me } = useApp();
	const [name, setName] = useState(game?.name ?? "");
	const [sent, setSent] = useState("");
	const [confirmName, setConfirmName] = useState("");
	const waiting = !game?.meta.installs;
	useEffect(() => {
		setName(game?.name ?? "");
	}, [game?.id]);
	// Until the first event arrives, keep checking so the page can celebrate it.
	useEffect(() => {
		if (!waiting) return;
		const t = setInterval(reloadGame, 4000);
		return () => clearInterval(t);
	}, [waiting, game?.id]);
	if (!game) return null;
	const origin = game.ingest_url;
	const sendTest = async () => {
		const hex = () =>
			Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
		// Sent to the admin's own address, which takes events too: the page's content policy allows no other,
		// and `origin` may be a different hostname that only games use.
		const res = await fetch("/v1/e", {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: JSON.stringify({
				key: game.public_key,
				install: `test-${hex()}`,
				session: `test-${hex()}`,
				platform: "other", // a test from the admin, not a player
				runtime: "browser",
				version: "0.0.0",
				events: [
					{ type: "session_start", ts: Date.now() },
					{ type: "design", name: "setup:test_event", ts: Date.now() },
				],
			}),
		});
		setSent(res.ok ? "Sent. It shows up on the Live page within a few seconds." : `The server answered ${res.status}.`);
		reloadGame();
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>Set up {game.name}</h1>
					<p class="sub">Three steps from here to your first chart.</p>
				</div>
			</div>
			<div class="two">
				<div class="panel stack">
					<ol class="steps">
						<li class="done">
							<div class="stack">
								<b>Copy the SDK into your game</b>
								<span class="muted">
									One file, no dependencies, about 5 KB compressed. It works on the web, in Capacitor, Electron and
									Tauri.
								</span>
								<span class="muted">
									A native game?{" "}
									<a href="https://github.com/krzysztofradomski/maywind#other-sdks" target="_blank" rel="noreferrer">
										There are SDKs for Rust, Swift, Godot and C++
									</a>
									, with the same calls.
								</span>
								<div class="row">
									<a class="btn" href="/sdk/maywind.js" download>
										<Icon name="download" />
										Download maywind.js
									</a>
									<a class="btn quiet" href="/sdk/maywind.d.ts" download>
										TypeScript types
									</a>
								</div>
							</div>
						</li>
						<li class="done">
							<div class="stack">
								<b>Start it when the game starts</b>
								<Code
									text={`import * as maywind from "./maywind.js";\n\nmaywind.init({\n  key: "${game.public_key}",\n  version: "1.0.0", // your game's version\n  endpoint: "${origin}",\n});`}
								/>
							</div>
						</li>
						<li class={waiting ? "" : "done"}>
							<div class="stack">
								<b>Send what matters</b>
								<Code
									text={`maywind.progress("level-1", "start");      // then "complete" or "fail"\nmaywind.design("shop:open");               // anything you want to count\nmaywind.purchase("coin_pack", 1.99, "USD");\nmaywind.earn("coins", 50, "level_reward");\nmaywind.spend("coins", 200, "powerup");\nwindow.addEventListener("error", (e) => maywind.error(e.message));`}
								/>
								<span class={waiting ? "pill live" : "pill"} style={{ justifySelf: "start" }}>
									{waiting ? (
										<>
											<i class="pulse" />
											Waiting for the first event…
										</>
									) : (
										<>
											<Icon name="check" />
											Receiving events from {fmt(game.meta.installs, "count")} installs
										</>
									)}
								</span>
								<div class="row">
									<button type="button" class="btn" onClick={sendTest}>
										Send a test event from here
									</button>
									{sent && <span class="muted">{sent}</span>}
								</div>
							</div>
						</li>
					</ol>
				</div>
				<div class="stack">
					<div class="panel stack">
						<div>
							<h2>Ask your AI agent</h2>
							<p>
								Maywind has an MCP server. Connect Claude Code, Cursor or another client and ask “where do players
								quit?” or “make level 6 easier”.
							</p>
						</div>
						<Code
							text={`claude mcp add --transport http maywind ${location.origin}/mcp \\\n  --header "Authorization: Bearer <your admin token>"`}
						/>
					</div>
					{me && can(principal(me), "manage_games", game.id) && (
						<>
							<form
								class="panel stack"
								onSubmit={async (e) => {
									e.preventDefault();
									await api(`/games/${game.id}`, { method: "PATCH", body: { name } });
									reloadGame();
									reloadGames();
								}}
							>
								<h2>Game details</h2>
								<label class="field">
									<span>Name</span>
									<div class="row">
										<input
											class="input grow"
											value={name}
											maxLength={80}
											onInput={(e) => setName(e.currentTarget.value)}
										/>
										<button type="submit" class="btn" disabled={name === game.name || !name.trim()}>
											Rename
										</button>
									</div>
								</label>
								<div class="field">
									<span>Key (public: it ships inside the game)</span>
									<Code text={game.public_key ?? ""} />
								</div>
							</form>
							<form
								class="panel stack"
								onSubmit={async (e) => {
									e.preventDefault();
									await api(`/games/${game.id}`, { method: "DELETE", body: { confirm: confirmName } });
									reloadGames();
									go("#/");
								}}
							>
								<div>
									<h2>Delete this game</h2>
									<p>
										Removes the game, its events, dashboards, remote config and tests. This can’t be undone, and builds
										already shipped with this key will be turned away.
									</p>
								</div>
								<div class="row">
									<input
										class="input grow"
										placeholder={`Type “${game.name}” to confirm`}
										value={confirmName}
										onInput={(e) => setConfirmName(e.currentTarget.value)}
									/>
									<button type="submit" class="btn danger" disabled={confirmName !== game.name}>
										Delete game
									</button>
								</div>
							</form>
						</>
					)}
				</div>
			</div>
			<HealthCard gameId={game.id} />
		</>
	);
}

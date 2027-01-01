// The Players page: what one player did, session by session and step by step. Reached from an error's stack, from the
// players seen last, or with the install id a player sends you. Names, fields and details are text sent by games: they
// are shown as text, never as markup.
import { useState } from "preact/hooks";
import { INSTALL_ID } from "../../sdk/wire.ts";
import type { Unit } from "../../src/catalogue.ts";
import type { OnePlayer, PlayerEvent, PlayerSession, RecentPlayer } from "../../src/player-types.ts";
import { ago, fmt, useApi, useApp } from "./lib.ts";
import { describe } from "./pages.tsx";
import type { SourceMap } from "./sourcemap.ts";
import { Stack, useMaps } from "./stack.tsx";

const moment = (ts: number) => `${new Date(ts).toISOString().slice(0, 16).replace("T", " ")} UTC`;
/** A session's clock: 0:07, 12:30, 1:02:03. */
const clock = (ms: number) => {
	const s = Math.max(0, Math.round(ms / 1000));
	const two = (n: number) => String(n).padStart(2, "0");
	return s < 3600
		? `${Math.floor(s / 60)}:${two(s % 60)}`
		: `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};

// The units of the measurements the SDKs take themselves; any other number stands as it came.
const MEASURED = new Map<string | null, Unit>([
	...["ttfb", "fcp", "lcp", "inp", "load", "boot"].map((name) => [name, "ms"] as const),
	["slow_frames", "percent"],
	["memory_mb", "mb"],
]);

// The number an event came with, where its sentence doesn't say it.
function amount(e: PlayerEvent): string {
	if (e.value === null || e.type === "resource" || e.type === "session_end") return "";
	if (e.type === "business" || e.type === "ad") return fmt(e.value, "money", e.currency ?? undefined);
	return fmt(e.value, (e.type === "perf" && MEASURED.get(e.name)) || "number");
}

const tone = (e: PlayerEvent) =>
	e.type === "error" || e.status === "fail"
		? "var(--down)"
		: e.type === "business"
			? "var(--sun)"
			: e.type === "perf"
				? "var(--line-2)"
				: "var(--wind)";

function Session({ s, open, maps }: { s: PlayerSession; open: boolean; maps: ReadonlyMap<string, SourceMap> }) {
	const errors = s.events.filter((e) => e.type === "error").length;
	return (
		<details class="panel session" open={open}>
			<summary>
				<h2>{moment(s.from)}</h2>
				<span class="muted">
					{fmt((s.to - s.from) / 1000, "seconds")} · {s.version} on {s.platform} · {fmt(s.events.length, "count")}{" "}
					events
				</span>
				{errors > 0 && (
					<span class="pill live">
						{errors} {errors === 1 ? "error" : "errors"}
					</span>
				)}
			</summary>
			<ol class="trail">
				{s.events.map((e, i) => (
					// two events can share a millisecond: the place in the list is part of the key
					<li key={`${i}/${e.ts}`}>
						<time title={moment(e.ts)}>{clock(e.ts - s.from)}</time>
						<i style={{ background: tone(e) }} />
						<div>
							<span class={e.type === "perf" ? "muted" : undefined}>{describe(e)}</span>{" "}
							{amount(e) && <b>{amount(e)}</b>} {e.item && <span class="muted">({e.item})</span>}
							{e.fields && <code>{e.fields}</code>}
							{e.detail && <Stack detail={e.detail} maps={maps} />}
						</div>
					</li>
				))}
			</ol>
		</details>
	);
}

function Player({ gameId, id }: { gameId: string; id: string }) {
	const { data, error } = useApi<OnePlayer>(`/games/${gameId}/installs/${encodeURIComponent(id)}`);
	const { maps } = useMaps(gameId, data?.sessions.flatMap((s) => s.events.map((e) => e.detail)) ?? [], true);
	if (error)
		return (
			<p class="err" role="alert">
				{error}
			</p>
		);
	if (!data) return <p class="muted">Loading…</p>;
	const { install: p, sessions, more } = data;
	return (
		<div class="stack">
			<div class="panel">
				<h2 class="mono">{p.install}</h2>
				<p>
					First seen {p.first_day} on {p.platform} ({p.runtime}), version {p.version}
					{p.country && `, from ${p.country}`}
					{p.source && `, came from ${p.source}`}.
				</p>
			</div>
			{sessions.length === 0 && <p class="muted">The game no longer keeps any of this player's events.</p>}
			{sessions.map((s, i) => (
				<Session key={s.session} s={s} open={i === 0} maps={maps} />
			))}
			{more && (
				<p class="muted">These are this player's latest 1,000 events. The Data page downloads the older ones.</p>
			)}
		</div>
	);
}

function Recent({ gameId }: { gameId: string }) {
	const { data, error } = useApi<{ players: RecentPlayer[] }>(`/games/${gameId}/recent-installs`);
	if (error)
		return (
			<p class="err" role="alert">
				{error}
			</p>
		);
	if (!data) return <p class="muted">Loading…</p>;
	if (!data.players.length)
		return (
			<div class="panel">
				<h2>Nobody has played yet</h2>
				<p>The players seen last are listed here once events arrive.</p>
			</div>
		);
	return (
		<div class="panel">
			<h2>Seen last</h2>
			<p class="muted">From the game's latest 2,000 events; sessions and errors are counted within them.</p>
			<div class="tablewrap">
				<table class="data" aria-label="Players seen last">
					<thead>
						<tr>
							<th class="text">Player</th>
							<th class="text">Last seen</th>
							<th class="text">Platform</th>
							<th class="text">Version</th>
							<th class="text">Country</th>
							<th>Sessions</th>
							<th>Errors</th>
						</tr>
					</thead>
					<tbody>
						{data.players.map((p) => (
							<tr key={p.install}>
								<td class="text">
									<a class="mono" href={`#/g/${gameId}/players/${p.install}`}>
										{p.install.slice(0, 12)}
									</a>
								</td>
								<td class="text">{ago(p.last_ts)} ago</td>
								<td class="text">{p.platform}</td>
								<td class="text">{p.version}</td>
								<td class="text">{p.country ?? "–"}</td>
								<td>{fmt(p.sessions, "count")}</td>
								<td>{fmt(p.errors, "count")}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

/** id: the install id in the page's address. Ids hold letters, digits, _ and - only, so none needs escaping. */
export function PlayersPage({ id }: { id?: string }) {
	const { game, go } = useApp();
	const [typed, setTyped] = useState("");
	if (!game) return null;
	const wanted = typed.trim();
	return (
		<>
			<div class="head">
				<div>
					<h1>{id ? "Player" : "Players"}</h1>
					<p class="sub">
						{id ? (
							<a href={`#/g/${game.id}/players`}>All players</a>
						) : (
							"What one player did, step by step: pick one, open one from an error's stack, or paste the install id a player sent you (installId() in the SDK shows it)."
						)}
					</p>
				</div>
			</div>
			{id ? (
				<Player gameId={game.id} id={id} />
			) : (
				<div class="stack">
					<form
						class="row"
						onSubmit={(e) => {
							e.preventDefault();
							if (INSTALL_ID.test(wanted)) go(`#/g/${game.id}/players/${wanted}`);
						}}
					>
						<input
							class="input grow"
							aria-label="Install id"
							placeholder="Install id"
							maxLength={64}
							value={typed}
							onInput={(e) => setTyped(e.currentTarget.value)}
						/>
						<button type="submit" class="btn" disabled={!INSTALL_ID.test(wanted)}>
							Open player
						</button>
					</form>
					<Recent gameId={game.id} />
				</div>
			)}
		</>
	);
}

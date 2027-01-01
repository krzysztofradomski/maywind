// The Errors page: the period's error groups (events with one fingerprint, or one message when sent without), what
// people decided about each (open, resolved or ignored) and whether a resolved one came back in a new version. Messages,
// stacks, versions and fields are text sent by games: they are shown as text, never as markup.
import { useState } from "preact/hooks";
import type { ErrorStack, ErrorStatus, StatusGroup } from "../../src/error-types.ts";
import { Spark } from "./charts.tsx";
import { ago, api, can, fmt, principal, query, useApi, useApp } from "./lib.ts";
import { FilterBar } from "./pages.tsx";
import { Pick } from "./segments.tsx";
import { AddMaps, Stack, useMaps } from "./stack.tsx";
import { useChange } from "./team.tsx";
import { Icon } from "./widgets.tsx";

const MAX_NOTE = 500;
type Show = "" | ErrorStatus | "regressed";
const SHOWN: [Show, string][] = [
	["", "All errors"],
	["regressed", "Regressed"],
	["open", "Open"],
	["resolved", "Resolved"],
	["ignored", "Ignored"],
];
type Detail = { group: StatusGroup; stacks: ErrorStack[] };

const when = (ts: number, version: string | null) => `${ago(ts)} ago${version ? `, ${version}` : ""}`;

function StatusPill({ g }: { g: StatusGroup }) {
	if (g.regressed) return <span class="pill live">Regressed</span>;
	return <span class={`pill${g.status === "open" ? "" : " off"}`}>{g.status}</span>;
}

function GroupDetail({
	gameId,
	id,
	edit,
	changed,
}: {
	gameId: string;
	id: string;
	edit: boolean;
	changed: () => void;
}) {
	const { filters } = useApp();
	const { data, error, reload } = useApi<Detail>(`/games/${gameId}/errors/${id}?${query(filters)}`);
	// What was typed, until it is saved; before that the group's stored note shows. (The page keys this by group.)
	const [typed, setTyped] = useState<string | null>(null);
	const { busy, error: problem, run } = useChange();
	const { maps, missing, reload: readAgain } = useMaps(gameId, data?.stacks.map((s) => s.detail) ?? [], edit);
	if (error) return <p class="err">{error}</p>;
	if (!data) return <p class="muted">Loading…</p>;
	const { group, stacks } = data;
	const note = typed ?? group.note ?? "";
	// `again` records the versions seen so far afresh (after a regression); without it, the same status changes only the note.
	const set = async (status: ErrorStatus, again = false) => {
		await run(async () => {
			await api(`/games/${gameId}/errors/${id}`, {
				method: "PATCH",
				body: { status, note: note.trim(), ...(again ? { again } : {}) },
			});
			setTyped(null);
			reload();
			changed();
		});
	};
	return (
		<div class="panel errdetail">
			<h2>
				{group.message} <StatusPill g={group} />
			</h2>
			{group.regressed && (
				<p class="err">
					This was resolved, and has happened again in a version it had not been seen in. Resolve it again once that is
					fixed.
				</p>
			)}
			<table class="data" aria-label="Versions">
				<thead>
					<tr>
						<th class="text">Version</th>
						<th>Events</th>
						<th class="text">First seen</th>
						<th class="text">Last seen</th>
					</tr>
				</thead>
				<tbody>
					{group.versions.map((v) => (
						<tr key={v.version}>
							<td class="text">{v.version}</td>
							<td>{fmt(v.events, "count")}</td>
							<td class="text">{ago(v.first_ts)} ago</td>
							<td class="text">{ago(v.last_ts)} ago</td>
						</tr>
					))}
				</tbody>
			</table>
			<h3>Last {stacks.length === 1 ? "stack" : `${stacks.length} stacks`}</h3>
			{stacks.length === 0 && <p class="muted">None of this group's errors came with a stack or fields.</p>}
			{stacks.map((s, i) => (
				// two errors can share a millisecond: the place in the list is part of the key
				<div class="stack" key={`${i}/${s.ts}${s.version}`}>
					<small class="muted">
						{ago(s.ts)} ago, {s.version} on {s.platform}
						{s.install && (
							<>
								{" · "}
								<a href={`#/g/${gameId}/players/${s.install}`}>What this player did</a>
							</>
						)}
					</small>
					{s.message !== group.message && <div class="mono">{s.message}</div>}
					{s.detail && <Stack detail={s.detail} maps={maps} />}
					{s.fields && (
						<small>
							Fields: <code>{s.fields}</code>
						</small>
					)}
				</div>
			))}
			{missing.length > 0 && <AddMaps gameId={gameId} missing={missing} added={readAgain} />}
			{edit ? (
				<>
					<label class="field">
						<span>Note</span>
						<textarea
							class="textarea"
							aria-label="Note"
							rows={2}
							maxLength={MAX_NOTE}
							value={note}
							onInput={(e) => setTyped(e.currentTarget.value)}
						/>
					</label>
					{problem && <p class="err">{problem}</p>}
					<div class="row">
						{group.status === "resolved" ? (
							<>
								{group.regressed && (
									<button type="button" class="btn primary" disabled={busy} onClick={() => set("resolved", true)}>
										<Icon name="check" />
										Resolve again
									</button>
								)}
								<button type="button" class="btn" disabled={busy} onClick={() => set("resolved")}>
									Update note
								</button>
							</>
						) : (
							<button type="button" class="btn primary" disabled={busy} onClick={() => set("resolved")}>
								<Icon name="check" />
								Resolve
							</button>
						)}
						{group.status !== "ignored" && (
							<button type="button" class="btn quiet" disabled={busy} onClick={() => set("ignored")}>
								Ignore
							</button>
						)}
						{group.status !== "open" && (
							<button type="button" class="btn quiet" disabled={busy} onClick={() => set("open")}>
								Reopen
							</button>
						)}
					</div>
				</>
			) : (
				group.note && <p>Note: {group.note}</p>
			)}
		</div>
	);
}

export function ErrorsPage() {
	const { game, me, viewer, filters } = useApp();
	const [show, setShow] = useState<Show>("");
	const [picked, setPicked] = useState<string | null>(null);
	const params = show === "regressed" ? { regressed: "1" } : { status: show || undefined };
	const list = useApi<{ groups: StatusGroup[] }>(game && `/games/${game.id}/errors?${query(filters, params)}`);
	const groups = list.data?.groups ?? [];
	const edit = !viewer && !!me && can(principal(me), "analyse", game?.id);
	if (!game) return null;
	// The open detail is the picked group while it is listed, else the first.
	const open = groups.find((g) => g.id === picked) ?? groups[0];
	return (
		<>
			<div class="head">
				<div>
					<h1>Errors</h1>
					<p class="sub">
						Errors the game reported, grouped by where they come from, so one bug under different numbers or player ids
						is one line. Resolve a group when it is fixed: if it comes back in a version it hadn't been seen in, it is
						listed first as regressed.
					</p>
				</div>
			</div>
			<FilterBar compare={false} />
			<div class="row">
				<Pick label="Show" value={show} options={SHOWN} off={false} set={setShow} />
			</div>
			{list.error ? (
				<p class="err">{list.error}</p>
			) : !list.data ? (
				<p class="muted">Counting…</p>
			) : groups.length === 0 ? (
				<div class="panel">
					<h2>No errors here</h2>
					<p>No errors{show ? ` that are ${show}` : ""} in this period.</p>
				</div>
			) : (
				<div class={`panel${list.stale ? " stale" : ""}`}>
					<div class="tablewrap">
						<table class="data" aria-label="Error groups">
							<thead>
								<tr>
									<th class="text">Error</th>
									<th>Events</th>
									<th>Players</th>
									<th>Sessions</th>
									<th class="text">First seen</th>
									<th class="text">Last seen</th>
									<th class="text">Platforms</th>
									<th class="text">14 days</th>
									<th class="text">Status</th>
								</tr>
							</thead>
							<tbody>
								{groups.map((g) => (
									<tr key={g.id} aria-current={open?.id === g.id ? "true" : undefined}>
										<td class="text">
											<button type="button" class="linklike" onClick={() => setPicked(g.id)}>
												{g.message}
											</button>
										</td>
										<td>{fmt(g.events, "count")}</td>
										<td>{fmt(g.installs, "count")}</td>
										<td>{fmt(g.sessions, "count")}</td>
										<td class="text">{when(g.first_ts, g.first_version)}</td>
										<td class="text">{when(g.last_ts, g.last_version)}</td>
										<td class="text">{g.platforms.join(", ")}</td>
										<td class="text">
											<Spark values={g.spark} width={84} height={24} />
										</td>
										<td class="text">
											<StatusPill g={g} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</div>
			)}
			{open && (
				<GroupDetail
					key={`${open.id}/${open.status}/${open.regressed}`}
					gameId={game.id}
					id={open.id}
					edit={edit}
					changed={list.reload}
				/>
			)}
		</>
	);
}

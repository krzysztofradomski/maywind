// Account screens share the same access vocabulary as the Worker; it enforces every change.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { contains, type Role } from "../../src/roles.ts";
import { api, can, principal, useApi, useApp } from "./lib.ts";
import { Code } from "./widgets.tsx";

type Scope = "*" | string[];
// A game's name, or its id when it is no longer listed.
const gameName = (games: { id: string; name: string }[], id: string) => games.find((g) => g.id === id)?.name ?? id;
const gameNames = (games: { id: string; name: string }[], which: Scope) =>
	which === "*" ? "All games" : which.map((id) => gameName(games, id)).join(", ") || "No games";
type Member = { id: string; email: string; name: string; role: Role; games: string; disabled_at: number | null };
type Token = {
	id: string;
	name: string;
	user_id: string | null;
	role: Role;
	games: string;
	write: number;
	expires_at: number | null;
	revoked_at: number | null;
};
const roles: Role[] = ["owner", "admin", "editor", "viewer"];
const scope = (stored: string): Scope => (stored === "*" ? "*" : (JSON.parse(stored) as string[]));

function Access({
	role,
	games,
	onRole,
	onGames,
}: {
	role: Role;
	games: Scope;
	onRole: (r: Role) => void;
	onGames: (g: Scope) => void;
}) {
	const { me, games: available } = useApp();
	if (!me) return null;
	const p = principal(me);
	return (
		<>
			<label class="field">
				<span>Role</span>
				<select
					class="input"
					value={role}
					onChange={(e) => {
						const next = e.currentTarget.value as Role;
						onRole(next);
						// An owner has every game, so there is no list to choose.
						if (next === "owner") onGames("*");
					}}
				>
					{roles
						.filter((r) => contains(p, { role: r, games: [] }))
						.map((r) => (
							<option key={r} value={r}>
								{r}
							</option>
						))}
				</select>
			</label>
			{role !== "owner" && (
				<fieldset class="access-games">
					<legend>Games</legend>
					{(me.games === "*" || me.role === "owner") && (
						<label>
							<input
								type="checkbox"
								checked={games === "*"}
								onChange={(e) => onGames(e.currentTarget.checked ? "*" : [])}
							/>{" "}
							All games
						</label>
					)}
					{available.map((g) => (
						<label key={g.id}>
							<input
								type="checkbox"
								disabled={games === "*"}
								checked={games === "*" || games.includes(g.id)}
								onChange={(e) => {
									if (games !== "*")
										onGames(e.currentTarget.checked ? [...games, g.id] : games.filter((id) => id !== g.id));
								}}
							/>{" "}
							{g.name}
						</label>
					))}
				</fieldset>
			)}
		</>
	);
}

// A secret shown once. It is not a live region, so a screen reader doesn't read it aloud: a separate polite note
// says it exists, and focus goes to Copy.
export function Once({
	value,
	message,
	created,
	dismiss,
}: {
	value: string;
	message: string;
	created: string;
	dismiss: () => void;
}) {
	return (
		<>
			<p class="sr" role="status">
				{created}
			</p>
			<div class="panel stack one-time">
				<p>{message}</p>
				<Code text={value} secret />
				<button type="button" class="btn" onClick={dismiss}>
					Dismiss
				</button>
			</div>
		</>
	);
}

// A form owns its pending/error state so a failed change never looks like a successful one.
export function useChange() {
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const run = async (change: () => Promise<void>) => {
		setBusy(true);
		setError("");
		try {
			await change();
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return { error, setError, busy, run };
}

/** A row's buttons, the last of which deletes (or revokes) what the row shows, after asking. */
export function Confirm({
	verb = "Delete",
	name,
	change,
	run,
	children,
}: {
	verb?: "Delete" | "Revoke";
	name: string;
	change: ReturnType<typeof useChange>;
	run: () => Promise<void>;
	children?: ComponentChildren;
}) {
	const [asking, setAsking] = useState(false);
	return asking ? (
		<div class="row">
			<span>
				{verb} {name}?
			</span>
			<button class="btn danger" type="button" disabled={change.busy} onClick={() => change.run(run)}>
				Confirm {verb.toLowerCase()}
			</button>
			<button class="btn" type="button" disabled={change.busy} onClick={() => setAsking(false)}>
				Cancel
			</button>
		</div>
	) : (
		<div class="row">
			{children}
			<button class="btn" type="button" onClick={() => setAsking(true)}>
				{verb}
			</button>
		</div>
	);
}

function MemberRow({ member, reload }: { member: Member; reload: () => void }) {
	const [role, setRole] = useState(member.role);
	const [games, setGames] = useState(scope(member.games));
	const [link, setLink] = useState("");
	const [emailed, setEmailed] = useState(false);
	const change = useChange();
	const { me, games: available } = useApp();
	const yours = !!me && me.id === member.id;
	// The Worker refuses changes to anyone above the caller, and to yourself, so those rows are shown, not offered.
	const editable = !yours && !!me && contains(principal(me), { role: member.role, games: scope(member.games) });
	return (
		<article class="panel stack">
			<h2>{yours ? `${member.name} (you)` : member.name}</h2>
			<p>
				{member.email} · {member.disabled_at === null ? "Enabled" : "Disabled"}
			</p>
			{!editable && (
				<p>
					{member.role} · {gameNames(available, games)}
				</p>
			)}
			{editable && (
				<form
					class="stack"
					onSubmit={(e) => {
						e.preventDefault();
						void change.run(async () => {
							await api(`/users/${member.id}`, { method: "PATCH", body: { role, games } });
							reload();
						});
					}}
				>
					<Access role={role} games={games} onRole={setRole} onGames={setGames} />
					<div class="row">
						<button class="btn" type="submit" disabled={change.busy}>
							Save access
						</button>
						<button
							class="btn"
							type="button"
							disabled={change.busy}
							onClick={() =>
								change.run(async () => {
									await api(`/users/${member.id}`, {
										method: "PATCH",
										body: { disabled: member.disabled_at === null },
									});
									reload();
								})
							}
						>
							{member.disabled_at === null ? "Disable" : "Enable"}
						</button>
						{/* With Cloudflare Access there's no password to reset. */}
						{!me?.access && (
							<button
								class="btn"
								type="button"
								disabled={change.busy}
								onClick={() =>
									change.run(async () => {
										setLink("");
										const r = await api<{ link: string; emailed: boolean }>(`/users/${member.id}/reset`, {
											method: "POST",
										});
										setLink(r.link);
										setEmailed(r.emailed);
									})
								}
							>
								Reset link
							</button>
						)}
					</div>
				</form>
			)}
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
			{link && (
				<Once
					value={link}
					message={`Send this link to ${member.name}. It works for 1 day.${emailed ? " It was also emailed to them." : ""}`}
					created="Link created."
					dismiss={() => setLink("")}
				/>
			)}
		</article>
	);
}

export function TeamPage() {
	const { me } = useApp();
	const members = useApi<{ users: Member[] }>("/users");
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [role, setRole] = useState<Role>("editor");
	const [games, setGames] = useState<Scope>(me?.games ?? []);
	const [invite, setInvite] = useState<{ link: string | null; name: string; email: string; emailed: boolean } | null>(
		null,
	);
	const change = useChange();
	return (
		<>
			<div class="head">
				<div>
					<h1>Team</h1>
				</div>
			</div>
			<div class="stack">
				<form
					class="panel stack"
					onSubmit={(e) => {
						e.preventDefault();
						void change.run(async () => {
							setInvite(null);
							const r = await api<{ link: string | null; emailed: boolean }>("/users", {
								method: "POST",
								body: { email, name, role, games },
							});
							setInvite({ link: r.link, name, email, emailed: r.emailed });
							members.reload();
						});
					}}
				>
					<h2>Invite a member</h2>
					<label class="field">
						<span>Email</span>
						<input
							class="input"
							type="email"
							required
							maxLength={200}
							value={email}
							onInput={(e) => setEmail(e.currentTarget.value)}
						/>
					</label>
					<label class="field">
						<span>Name</span>
						<input
							class="input"
							required
							maxLength={200}
							value={name}
							onInput={(e) => setName(e.currentTarget.value)}
						/>
					</label>
					<Access role={role} games={games} onRole={setRole} onGames={setGames} />
					<button class="btn primary" type="submit" disabled={change.busy}>
						Invite member
					</button>
					{change.error && (
						<p class="err" role="alert">
							{change.error}
						</p>
					)}
				</form>
				{invite && !invite.link && (
					<p role="status">
						{invite.name} is a member. They sign in through Cloudflare Access as {invite.email}; your Access policy has
						to let that address in too.
					</p>
				)}
				{invite?.link && (
					<Once
						value={invite.link}
						message={`Send this link to ${invite.name}. It works for 7 days.${invite.emailed ? " It was also emailed to them." : ""}`}
						created="Link created."
						dismiss={() => setInvite(null)}
					/>
				)}
				{members.error && (
					<p class="err" role="alert">
						{members.error}
					</p>
				)}
				{members.loading && !members.data && <p role="status">Loading members…</p>}
				{members.data?.users.length === 0 && <p>No members yet.</p>}
				{members.data?.users.map((m) => (
					<MemberRow key={m.id} member={m} reload={members.reload} />
				))}
			</div>
		</>
	);
}

function TokenRow({ token, reload }: { token: Token; reload: () => void }) {
	const { games } = useApp();
	const change = useChange();
	return (
		<article class="panel stack">
			<h2>{token.name}</h2>
			<p>
				{token.role} · {token.write ? "Writes allowed" : "Read only"} · {gameNames(games, scope(token.games))} ·{" "}
				{token.user_id ?? "Admin token"}
			</p>
			<p>{token.expires_at === null ? "No expiry" : `Expires ${new Date(token.expires_at).toLocaleString()}`}</p>
			{token.revoked_at !== null ? (
				<p>Revoked</p>
			) : (
				<Confirm
					verb="Revoke"
					name={token.name}
					change={change}
					run={async () => {
						await api(`/tokens/${token.id}`, { method: "DELETE" });
						reload();
					}}
				/>
			)}
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
		</article>
	);
}

export function TokensPage() {
	const { me } = useApp();
	const tokens = useApi<{ tokens: Token[] }>("/tokens");
	const [name, setName] = useState("");
	const [role, setRole] = useState<Role>(me?.role ?? "viewer");
	const [games, setGames] = useState<Scope>(me?.games ?? []);
	const [write, setWrite] = useState(false);
	const [days, setDays] = useState("");
	const [secret, setSecret] = useState("");
	const change = useChange();
	return (
		<>
			<div class="head">
				<div>
					<h1>Tokens</h1>
					<p class="sub">
						{me && can(principal(me), "manage_team") ? "Your tokens and your team's tokens." : "Your API tokens."}
					</p>
				</div>
			</div>
			<div class="stack">
				<form
					class="panel stack"
					onSubmit={(e) => {
						e.preventDefault();
						void change.run(async () => {
							setSecret("");
							const r = await api<{ token: string }>("/tokens", {
								method: "POST",
								body: { name, role, games, write, ...(days ? { expires_days: Number(days) } : {}) },
							});
							setSecret(r.token);
							tokens.reload();
						});
					}}
				>
					<h2>Create a token</h2>
					<label class="field">
						<span>Name</span>
						<input
							class="input"
							required
							maxLength={200}
							value={name}
							onInput={(e) => setName(e.currentTarget.value)}
						/>
					</label>
					<Access role={role} games={games} onRole={setRole} onGames={setGames} />
					<label>
						<input type="checkbox" checked={write} onChange={(e) => setWrite(e.currentTarget.checked)} /> Allow writes
					</label>
					<label class="field">
						<span>Expiry in days (leave empty for none)</span>
						<input
							class="input"
							type="number"
							min="1"
							step="1"
							value={days}
							onInput={(e) => setDays(e.currentTarget.value)}
						/>
					</label>
					<button class="btn primary" type="submit" disabled={change.busy}>
						Create token
					</button>
					{change.error && (
						<p class="err" role="alert">
							{change.error}
						</p>
					)}
				</form>
				{secret && (
					<Once
						value={secret}
						message="Copy it now: it won't be shown again."
						created="Token created."
						dismiss={() => setSecret("")}
					/>
				)}
				<div class="stack token-list">
					{tokens.error && (
						<p class="err" role="alert">
							{tokens.error}
						</p>
					)}
					{tokens.loading && !tokens.data && <p role="status">Loading tokens…</p>}
					{tokens.data?.tokens.length === 0 && <p>No tokens yet.</p>}
					{tokens.data?.tokens.map((t) => (
						<TokenRow key={t.id} token={t} reload={tokens.reload} />
					))}
				</div>
			</div>
		</>
	);
}

type Entry = {
	id: number;
	ts: number;
	actor: string;
	actor_kind: string;
	action: string;
	game: string | null;
	target: string | null;
	detail: Record<string, unknown> | null;
};
type Audit = { entries: Entry[]; next: number | null };
function AuditResults({ filters, actorName }: { filters: string; actorName: (e: Entry) => string }) {
	const { games } = useApp();
	const first = useApi<Audit>(`/audit?${filters}`);
	const [more, setMore] = useState<Entry[]>([]);
	const [next, setNext] = useState<number | null>(null);
	const change = useChange();
	useEffect(() => {
		if (first.data) setNext(first.data.next);
	}, [first.data]);
	return (
		<div class="stack audit-list">
			{first.error && (
				<p class="err" role="alert">
					{first.error}
				</p>
			)}
			{first.loading && <p role="status">Loading audit entries…</p>}
			{first.data?.entries.length === 0 && <p>No audit entries.</p>}
			{[...(first.data?.entries ?? []), ...more].map((e) => (
				<article class="panel stack" key={e.id}>
					<p>
						<time dateTime={new Date(e.ts).toISOString()}>{new Date(e.ts).toLocaleString()}</time> · {actorName(e)} ·{" "}
						{e.action} · {e.game === null ? "–" : gameName(games, e.game)} · {e.target ?? "–"}
					</p>
					{e.detail && (
						<details>
							<summary>Detail</summary>
							<pre class="audit-detail">{JSON.stringify(e.detail, null, 2)}</pre>
						</details>
					)}
				</article>
			))}
			{next !== null && (
				<button
					class="btn"
					type="button"
					disabled={change.busy}
					onClick={() =>
						change.run(async () => {
							const r = await api<Audit>(`/audit?${filters}&before=${next}`);
							setMore((old) => [...old, ...r.entries]);
							setNext(r.next);
						})
					}
				>
					Load more
				</button>
			)}
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
		</div>
	);
}

export function AuditPage() {
	const { games } = useApp();
	const [game, setGame] = useState("");
	const [actor, setActor] = useState("");
	const [filters, setFilters] = useState("");
	const members = useApi<{ users: Member[] }>("/users");
	const tokens = useApi<{ tokens: Token[] }>("/tokens");
	// A member picks their own name, so it may copy the admin token's or another member's: their email, which is
	// theirs alone, goes beside it, and the admin token is named from the entry's kind.
	const memberLabel = (u: Member) => `${u.name} <${u.email}>`;
	const actorName = (e: Entry) => {
		if (e.actor_kind === "admin_token") return "Admin token (deployment)";
		const member = members.data?.users.find((u) => u.id === e.actor);
		if (member) return memberLabel(member);
		const token = tokens.data?.tokens.find((k) => k.id === e.actor);
		if (token) return `API token ${token.name}`;
		return e.actor_kind === "api_token" ? `API token ${e.actor}` : e.actor;
	};
	return (
		<>
			<div class="head">
				<div>
					<h1>Audit</h1>
					<p class="sub">Newest changes first.</p>
				</div>
			</div>
			<div class="stack">
				<form
					class="panel row"
					onSubmit={(e) => {
						e.preventDefault();
						setFilters(new URLSearchParams({ game, actor }).toString());
					}}
				>
					<label class="field">
						<span>Game</span>
						<select class="input" value={game} onChange={(e) => setGame(e.currentTarget.value)}>
							<option value="">All games</option>
							{games.map((g) => (
								<option key={g.id} value={g.id}>
									{g.name}
								</option>
							))}
						</select>
					</label>
					<label class="field grow">
						<span>Actor</span>
						<select class="input" value={actor} onChange={(e) => setActor(e.currentTarget.value)}>
							<option value="">Anyone</option>
							<option value="admin_token">Admin token (deployment)</option>
							{members.data?.users.map((u) => (
								<option key={u.id} value={u.id}>
									{memberLabel(u)}
								</option>
							))}
						</select>
					</label>
					<button class="btn" type="submit">
						Filter
					</button>
				</form>
				<AuditResults key={filters} filters={filters} actorName={actorName} />
			</div>
		</>
	);
}

export function PasswordPage() {
	const [current, setCurrent] = useState("");
	const [password, setPassword] = useState("");
	const [done, setDone] = useState(false);
	const change = useChange();
	const field = (label: string, value: string, set: (v: string) => void, fresh: boolean) => (
		<label class="field">
			<span>{label}</span>
			<input
				class="input"
				type="password"
				autocomplete={fresh ? "new-password" : "current-password"}
				required
				minLength={fresh ? 12 : undefined}
				value={value}
				onInput={(e) => {
					set(e.currentTarget.value);
					setDone(false);
				}}
			/>
		</label>
	);
	return (
		<>
			<div class="head">
				<div>
					<h1>Password</h1>
					<p class="sub">Changing it signs you out on every other device.</p>
				</div>
			</div>
			<form
				class="panel stack"
				onSubmit={(e) => {
					e.preventDefault();
					void change.run(async () => {
						await api("/me/password", { method: "POST", body: { current_password: current, password } });
						setCurrent("");
						setPassword("");
						setDone(true);
					});
				}}
			>
				{field("Current password", current, setCurrent, false)}
				{field("New password, 12 characters or more", password, setPassword, true)}
				{change.error && (
					<p class="err" role="alert">
						{change.error}
					</p>
				)}
				<p role="status">{done ? "Password changed. You're signed out everywhere else." : ""}</p>
				<button
					class="btn primary"
					type="submit"
					style={{ alignSelf: "flex-start" }}
					disabled={change.busy || !current || password.length < 12}
				>
					Change password
				</button>
			</form>
		</>
	);
}

export function InvitePage({ token, onDone }: { token: string; onDone: () => void }) {
	const [password, setPassword] = useState("");
	const change = useChange();
	return (
		<div class="login">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void change.run(async () => {
						await api(`/invites/${encodeURIComponent(token)}`, { method: "POST", body: { password } });
						onDone();
					});
				}}
			>
				<h1>Set your password</h1>
				<p class="muted">Use 12 characters or more.</p>
				<label class="field">
					<span>Password</span>
					<input
						class="input"
						type="password"
						autocomplete="new-password"
						required
						minLength={12}
						value={password}
						onInput={(e) => setPassword(e.currentTarget.value)}
					/>
				</label>
				{change.error && (
					<p class="err" role="alert">
						{change.error}
					</p>
				)}
				<button class="btn primary" type="submit" disabled={change.busy || password.length < 12}>
					Set password
				</button>
				<a class="muted" href="#/">
					Back to sign in
				</a>
			</form>
		</div>
	);
}

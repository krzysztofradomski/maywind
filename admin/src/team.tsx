// Account screens share the same access vocabulary as the Worker; it enforces every change.
import { useEffect, useState } from "preact/hooks";
import { contains, type Role } from "../../src/roles.ts";
import { api, can, principal, useApi, useApp } from "./lib.ts";
import { Code } from "./manage.tsx";

type Scope = "*" | string[];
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
				<select class="input" value={role} onChange={(e) => onRole(e.currentTarget.value as Role)}>
					{roles
						.filter((r) => contains(p, { role: r, games: [] }))
						.map((r) => (
							<option key={r} value={r}>
								{r}
							</option>
						))}
				</select>
			</label>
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
		</>
	);
}

function Once({ value, message, dismiss }: { value: string; message: string; dismiss: () => void }) {
	return (
		<div class="panel stack one-time" role="status">
			<p>{message}</p>
			<Code text={value} />
			<button type="button" class="btn" onClick={dismiss}>
				Dismiss
			</button>
		</div>
	);
}

// A form owns its pending/error state so a failed change never looks like a successful one.
function useChange() {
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
	return { error, busy, run };
}

function MemberRow({ member, reload }: { member: Member; reload: () => void }) {
	const [role, setRole] = useState(member.role);
	const [games, setGames] = useState(scope(member.games));
	const [link, setLink] = useState("");
	const change = useChange();
	return (
		<article class="panel stack">
			<h2>{member.name}</h2>
			<p>
				{member.email} · {member.disabled_at === null ? "Enabled" : "Disabled"}
			</p>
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
								await api(`/users/${member.id}`, { method: "PATCH", body: { disabled: member.disabled_at === null } });
								reload();
							})
						}
					>
						{member.disabled_at === null ? "Disable" : "Enable"}
					</button>
					<button
						class="btn"
						type="button"
						disabled={change.busy}
						onClick={() =>
							change.run(async () => {
								setLink("");
								const r = await api<{ link: string }>(`/users/${member.id}/reset`, { method: "POST" });
								setLink(r.link);
							})
						}
					>
						Reset link
					</button>
				</div>
			</form>
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
			{link && (
				<Once
					value={link}
					message={`Send this link to ${member.name}. It works for 1 day.`}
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
	const [invite, setInvite] = useState<{ link: string; name: string } | null>(null);
	const change = useChange();
	return (
		<>
			<header class="head">
				<h1>Team</h1>
			</header>
			<div class="stack">
				<form
					class="panel stack"
					onSubmit={(e) => {
						e.preventDefault();
						void change.run(async () => {
							setInvite(null);
							const r = await api<{ link: string }>("/users", { method: "POST", body: { email, name, role, games } });
							setInvite({ link: r.link, name });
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
				{invite && (
					<Once
						value={invite.link}
						message={`Send this link to ${invite.name}. It works for 7 days.`}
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
	const [confirming, setConfirming] = useState(false);
	const change = useChange();
	return (
		<article class="panel stack">
			<h2>{token.name}</h2>
			<p>
				{token.role} · {token.write ? "Writes allowed" : "Read only"} ·{" "}
				{token.games === "*" ? "All games" : scope(token.games).toString()} · {token.user_id ?? "Admin token"}
			</p>
			<p>{token.expires_at === null ? "No expiry" : `Expires ${new Date(token.expires_at).toLocaleString()}`}</p>
			{token.revoked_at !== null ? (
				<p>Revoked</p>
			) : confirming ? (
				<div class="row">
					<span>Revoke {token.name}?</span>
					<button
						class="btn danger"
						type="button"
						disabled={change.busy}
						onClick={() =>
							change.run(async () => {
								await api(`/tokens/${token.id}`, { method: "DELETE" });
								setConfirming(false);
								reload();
							})
						}
					>
						Confirm revoke
					</button>
					<button class="btn" type="button" disabled={change.busy} onClick={() => setConfirming(false)}>
						Cancel
					</button>
				</div>
			) : (
				<button class="btn" type="button" onClick={() => setConfirming(true)}>
					Revoke
				</button>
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
			<header class="head">
				<h1>Tokens</h1>
				<p>{me && can(principal(me), "manage_team") ? "Your tokens and your team's tokens." : "Your API tokens."}</p>
			</header>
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
					<Once value={secret} message="Copy it now: it won't be shown again." dismiss={() => setSecret("")} />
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
function AuditResults({ filters }: { filters: string }) {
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
						<time dateTime={new Date(e.ts).toISOString()}>{new Date(e.ts).toLocaleString()}</time> · {e.actor} (
						{e.actor_kind}) · {e.action} · {e.game ?? "All games"} · {e.target ?? "–"}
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
	return (
		<>
			<header class="head">
				<h1>Audit</h1>
				<p>Newest changes first.</p>
			</header>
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
						<input class="input" value={actor} onInput={(e) => setActor(e.currentTarget.value)} />
					</label>
					<button class="btn" type="submit">
						Filter
					</button>
				</form>
				<AuditResults key={filters} filters={filters} />
			</div>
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
						location.hash = "#/";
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
			</form>
		</div>
	);
}

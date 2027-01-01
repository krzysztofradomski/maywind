// The Settings page: the deployment's email (Email Service binding, From address, a test send), the channels
// notifications go to, the daily export to a bucket, the reporting currency and the status page. Members with access to
// every game manage it; the Worker
// checks each change.
import { useEffect, useState } from "preact/hooks";
import { api, databaseFill, type GameListItem, useApi } from "./lib.ts";
import { Confirm, Once, useChange } from "./team.tsx";

type MailStatus = {
	binding: boolean;
	from: string | null;
	suggested: string | null;
	ready: boolean;
	fix: string | null;
};
type Delivery = { ok: true } | { ok: false; error: string; fix: string | null };
type Kind = "email" | "slack" | "discord" | "webhook";
type Channel = {
	id: string;
	name: string;
	kind: Kind;
	target: string;
	created_at: number;
	last_ok: number | null;
	last_error: string | null;
	last_fix: string | null;
};

const KINDS: { kind: Kind; label: string; placeholder: string }[] = [
	{ kind: "slack", label: "Slack", placeholder: "https://hooks.slack.com/services/…" },
	{ kind: "discord", label: "Discord", placeholder: "https://discord.com/api/webhooks/…" },
	{ kind: "webhook", label: "Webhook", placeholder: "https://example.com/maywind-hook" },
	{ kind: "email", label: "Email", placeholder: "ops@example.com, lead@example.com" },
];
const kindLabel = (kind: Kind) => KINDS.find((k) => k.kind === kind)?.label ?? kind;

// What a delivery did, for a person: it worked, or what failed and what to do.
function Outcome({ result, worked }: { result: Delivery | null; worked: string }) {
	if (!result) return null;
	return result.ok ? (
		<p role="status">{worked}</p>
	) : (
		<div class="stack" role="alert">
			<p class="err">Failed: {result.error}</p>
			{result.fix && <p class="fix">{result.fix}</p>}
		</div>
	);
}

type Note = { id: number; ts: number; title: string; body: string; resolved_at: number | null };
type StatusPageSetting = { public: boolean; host: string | null; notes: Note[] };
type CurrencySetting = {
	value: string | null;
	options: string[];
	latest: string | null;
	rates?: { ok: true; outcome: string } | { ok: false; error: string };
};
type Settings = { email: MailStatus; status_page: StatusPageSetting; currency: CurrencySetting };
type Status = ReturnType<typeof useApi<Settings>>;

// Revenue in one currency: every purchase converted at the ECB's rate of its day. Unset, each game's revenue stays in
// its main currency and the Portfolio totals each currency apart.
function CurrencyCard({ status }: { status: Status }) {
	const setting = status.data?.currency ?? null;
	const change = useChange();
	const [failed, setFailed] = useState("");
	return (
		<section class="panel stack settings-card">
			<h2>Reporting currency</h2>
			<p>
				Revenue in every currency, converted into one at the European Central Bank's daily reference rates: each
				purchase at the rate of its day, or the latest before it on weekends and holidays. Currencies the ECB doesn't
				publish are left out, and each chart says which.
			</p>
			{!setting ? (
				status.loading && <p role="status">Loading…</p>
			) : (
				<>
					<label class="field">
						<span>Reporting currency</span>
						<select
							class="input"
							value={setting.value ?? ""}
							disabled={change.busy}
							onChange={(e) => {
								const currency = e.currentTarget.value || null;
								void change.run(async () => {
									const saved = await api<CurrencySetting>("/settings/currency", {
										method: "PUT",
										body: { currency },
									});
									setFailed(saved.rates && !saved.rates.ok ? saved.rates.error : "");
									status.reload();
								});
							}}
						>
							<option value="">Keep each currency separate</option>
							{setting.options.map((code) => (
								<option key={code} value={code}>
									{code}
								</option>
							))}
						</select>
					</label>
					<p role="status">
						{setting.value
							? `Revenue is shown in ${setting.value}. ${setting.latest ? `Rates up to ${setting.latest}` : "No rates yet"}, fetched daily at 16:30 UTC.`
							: "Each game's revenue is shown in its main currency, never added across currencies."}
					</p>
					{failed && (
						<p class="err" role="alert">
							Couldn't fetch the rates: {failed} The daily job tries again at 16:30 UTC.
						</p>
					)}
					{change.error && (
						<p class="err" role="alert">
							{change.error}
						</p>
					)}
				</>
			)}
		</section>
	);
}

function EmailCard({ status }: { status: Status }) {
	const mail = status.data?.email ?? null;
	const [from, setFrom] = useState("");
	const [to, setTo] = useState("");
	const [result, setResult] = useState<Delivery | null>(null);
	const [sentTo, setSentTo] = useState("");
	const save = useChange();
	const test = useChange();
	// The saved address, or the suggested one, fills the field once the status arrives.
	useEffect(() => {
		if (mail) setFrom(mail.from ?? mail.suggested ?? "");
	}, [mail?.from, mail?.suggested]);
	return (
		<section class="panel stack settings-card">
			<h2>Email</h2>
			{status.error && (
				<p class="err" role="alert">
					{status.error}
				</p>
			)}
			{!mail ? (
				status.loading && <p role="status">Loading…</p>
			) : !mail.binding ? (
				<>
					<p>Not set up: this deployment has no Email Service binding. Slack, Discord and webhooks work without it.</p>
					{mail.fix && <pre class="fix">{mail.fix}</pre>}
				</>
			) : (
				<>
					<p>{mail.ready ? `Ready: mail goes out from ${mail.from}.` : mail.fix}</p>
					<form
						class="row"
						onSubmit={(e) => {
							e.preventDefault();
							void save.run(async () => {
								await api("/settings/email", { method: "PUT", body: { from: from.trim() || null } });
								status.reload();
							});
						}}
					>
						<label class="field">
							<span>From</span>
							<input
								class="input"
								type="email"
								maxLength={254}
								placeholder={mail.suggested ?? "maywind@example.com"}
								value={from}
								onInput={(e) => setFrom(e.currentTarget.value)}
							/>
						</label>
						<button class="btn" type="submit" disabled={save.busy}>
							Save
						</button>
					</form>
					{save.error && (
						<p class="err" role="alert">
							{save.error}
						</p>
					)}
					{mail.ready && (
						<form
							class="row"
							onSubmit={(e) => {
								e.preventDefault();
								void test.run(async () => {
									setResult(null);
									const address = to.trim();
									setResult(
										await api<Delivery>("/settings/email/test", {
											method: "POST",
											body: address ? { to: address } : {},
										}),
									);
									setSentTo(address || "your address");
								});
							}}
						>
							<label class="field">
								<span>Send a test to</span>
								<input
									class="input"
									type="email"
									maxLength={254}
									placeholder="Your own address"
									value={to}
									onInput={(e) => setTo(e.currentTarget.value)}
								/>
							</label>
							<button class="btn" type="submit" disabled={test.busy}>
								Send test
							</button>
						</form>
					)}
					{test.error && (
						<p class="err" role="alert">
							{test.error}
						</p>
					)}
					<Outcome result={result} worked={`Sent to ${sentTo}. Check that it arrived.`} />
				</>
			)}
		</section>
	);
}

function ChannelRow({ channel, reload }: { channel: Channel; reload: () => void }) {
	const [result, setResult] = useState<Delivery | null>(null);
	const change = useChange();
	return (
		<article class="stack channel">
			<h3>{channel.name}</h3>
			<p class="muted">
				{kindLabel(channel.kind)} · <span class="mono">{channel.target}</span>
			</p>
			{result ? (
				<Outcome result={result} worked="Test sent." />
			) : channel.last_error ? (
				<div class="stack">
					<p class="err">Last delivery failed: {channel.last_error}</p>
					{channel.last_fix && <p class="fix">{channel.last_fix}</p>}
				</div>
			) : (
				channel.last_ok !== null && <p class="muted">Last delivered {new Date(channel.last_ok).toLocaleString()}</p>
			)}
			<Confirm
				name={channel.name}
				change={change}
				run={async () => {
					await api(`/channels/${channel.id}`, { method: "DELETE" });
					reload();
				}}
			>
				<button
					class="btn"
					type="button"
					disabled={change.busy}
					onClick={() =>
						change.run(async () => {
							setResult(null);
							setResult(await api<Delivery>(`/channels/${channel.id}/test`, { method: "POST" }));
						})
					}
				>
					Test
				</button>
			</Confirm>
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
		</article>
	);
}

function ChannelsCard({ mail }: { mail: MailStatus | null }) {
	const list = useApi<{ channels: Channel[] }>("/channels");
	const [name, setName] = useState("");
	const [kind, setKind] = useState<Kind>("slack");
	const [target, setTarget] = useState("");
	const [secret, setSecret] = useState("");
	const change = useChange();
	// An email channel needs the Email Service binding, so it is offered only where there is one.
	const kinds = KINDS.filter((k) => k.kind !== "email" || mail?.binding);
	return (
		<section class="panel stack settings-card">
			<h2>Channels</h2>
			<p>
				Where alerts and reports go. A webhook gets each message as JSON, signed with the channel's secret in
				x-maywind-signature (sha256= and the HMAC-SHA256 of the x-maywind-timestamp header, a dot and the body). Channel
				names are seen by everyone who sets up an alert or a report.
			</p>
			<form
				class="stack"
				onSubmit={(e) => {
					e.preventDefault();
					void change.run(async () => {
						setSecret("");
						const made = await api<{ secret: string }>("/channels", { method: "POST", body: { name, kind, target } });
						setName("");
						setTarget("");
						if (kind === "webhook") setSecret(made.secret);
						list.reload();
					});
				}}
			>
				<div class="row">
					<label class="field">
						<span>Name</span>
						<input class="input" required maxLength={80} value={name} onInput={(e) => setName(e.currentTarget.value)} />
					</label>
					<label class="field">
						<span>Kind</span>
						<select class="input" value={kind} onChange={(e) => setKind(e.currentTarget.value as Kind)}>
							{kinds.map((k) => (
								<option key={k.kind} value={k.kind}>
									{k.label}
								</option>
							))}
						</select>
					</label>
				</div>
				<label class="field">
					<span>{kind === "email" ? "Addresses (up to 20, separated by commas)" : "Address"}</span>
					<input
						class="input"
						required
						placeholder={KINDS.find((k) => k.kind === kind)?.placeholder}
						value={target}
						onInput={(e) => setTarget(e.currentTarget.value)}
					/>
				</label>
				<div class="row">
					<button class="btn primary" type="submit" disabled={change.busy}>
						Add channel
					</button>
				</div>
				{change.error && (
					<p class="err" role="alert">
						{change.error}
					</p>
				)}
			</form>
			{secret && (
				<Once
					value={secret}
					message="The webhook's signing secret. Copy it now: it won't be shown again."
					created="Channel added."
					dismiss={() => setSecret("")}
				/>
			)}
			<div class="stack channel-list">
				{list.error && (
					<p class="err" role="alert">
						{list.error}
					</p>
				)}
				{list.loading && !list.data && <p role="status">Loading channels…</p>}
				{list.data?.channels.length === 0 && <p>No channels yet.</p>}
				{list.data?.channels.map((c) => (
					<ChannelRow key={c.id} channel={c} reload={list.reload} />
				))}
			</div>
		</section>
	);
}

type ExportTarget = "off" | "r2" | "s3";
type ExportSetting = {
	target: ExportTarget;
	endpoint: string | null;
	bucket: string | null;
	region: string | null;
	prefix: string;
	games: "*" | string[];
	/** Whether the deployment has the EXPORTS (R2) binding, and the S3 key's two secrets. */
	r2: boolean;
	s3: boolean;
	last: { at: number; day: string; game: string; files: number; error: string | null; fix: string | null } | null;
};

// The daily export: where each game's events of the day before go, at 02:00 UTC. The S3 key is two Worker secrets,
// set outside the admin; the card says whether they are there.
function DataCard() {
	const setting = useApi<ExportSetting>("/settings/export");
	const games = useApi<{ games: GameListItem[] }>("/games");
	const s = setting.data;
	const [target, setTarget] = useState<ExportTarget>("off");
	const [endpoint, setEndpoint] = useState("");
	const [bucket, setBucket] = useState("");
	const [region, setRegion] = useState("");
	const [prefix, setPrefix] = useState("");
	const [every, setEvery] = useState(true);
	const [chosen, setChosen] = useState<string[]>([]);
	const [result, setResult] = useState<Delivery | null>(null);
	const save = useChange();
	const test = useChange();
	// The saved settings fill the form once they arrive.
	useEffect(() => {
		if (!s) return;
		setTarget(s.target);
		setEndpoint(s.endpoint ?? "");
		setBucket(s.bucket ?? "");
		setRegion(s.region ?? "");
		setPrefix(s.prefix);
		setEvery(s.games === "*");
		setChosen(s.games === "*" ? [] : s.games);
	}, [s]);
	const last = s?.last ?? null;
	return (
		<section class="panel stack settings-card">
			<h2>Data</h2>
			<p>
				Every day at 02:00 UTC, each game's events of the day before go to your own bucket as gzipped NDJSON, ready for
				BigQuery, DuckDB or ClickHouse:{" "}
				<span class="mono">&lt;prefix&gt;/&lt;game&gt;/events/YYYY/MM/DD-0001.ndjson.gz</span>, and the installs first
				seen that day under <span class="mono">installs/</span>. The Data page downloads any range by hand. How long a
				game's events are kept is set on its Setup page, under Keep events.
			</p>
			{setting.error && (
				<p class="err" role="alert">
					{setting.error}
				</p>
			)}
			{!s ? (
				setting.loading && <p role="status">Loading…</p>
			) : (
				<>
					<form
						class="stack"
						onSubmit={(e) => {
							e.preventDefault();
							void save.run(async () => {
								setResult(null);
								await api("/settings/export", {
									method: "PUT",
									body: {
										target,
										endpoint: endpoint.trim() || null,
										bucket: bucket.trim() || null,
										region: region.trim() || null,
										prefix: prefix.trim(),
										games: every ? "*" : chosen,
									},
								});
								setting.reload();
							});
						}}
					>
						<label class="field">
							<span>Export to</span>
							<select class="input" value={target} onChange={(e) => setTarget(e.currentTarget.value as ExportTarget)}>
								<option value="off">Off</option>
								<option value="r2" disabled={!s.r2}>
									R2 bucket of this account (EXPORTS binding){s.r2 ? "" : ": not set up"}
								</option>
								<option value="s3">S3-compatible bucket (S3, R2, Google Cloud Storage, MinIO)</option>
							</select>
						</label>
						{target === "r2" && !s.r2 && (
							<pre class="fix">
								{
									"To export to R2 through a binding: pnpm exec wrangler r2 bucket create maywind-exports, then uncomment the r2_buckets block in wrangler.jsonc and deploy again."
								}
							</pre>
						)}
						{target === "s3" && (
							<>
								<p class="muted">
									The bucket's access key is two Worker secrets, never stored here:{" "}
									{s.s3 ? (
										"both are set."
									) : (
										<>
											not set yet. Run <span class="mono">pnpm exec wrangler secret put EXPORT_S3_KEY_ID</span> and{" "}
											<span class="mono">pnpm exec wrangler secret put EXPORT_S3_SECRET</span>.
										</>
									)}{" "}
									For Google Cloud Storage use an HMAC key, endpoint https://storage.googleapis.com and region auto; for
									R2's S3 API, https://&lt;account id&gt;.r2.cloudflarestorage.com and region auto.
								</p>
								<div class="row">
									<label class="field">
										<span>Endpoint</span>
										<input
											class="input"
											placeholder="https://s3.eu-west-1.amazonaws.com"
											value={endpoint}
											onInput={(e) => setEndpoint(e.currentTarget.value)}
										/>
									</label>
									<label class="field">
										<span>Bucket</span>
										<input class="input" value={bucket} onInput={(e) => setBucket(e.currentTarget.value)} />
									</label>
									<label class="field">
										<span>Region</span>
										<input
											class="input"
											placeholder="eu-west-1 or auto"
											value={region}
											onInput={(e) => setRegion(e.currentTarget.value)}
										/>
									</label>
								</div>
							</>
						)}
						{target !== "off" && (
							<>
								<label class="field">
									<span>Prefix</span>
									<input
										class="input"
										maxLength={200}
										placeholder="maywind"
										value={prefix}
										onInput={(e) => setPrefix(e.currentTarget.value)}
									/>
								</label>
								<label class="row">
									<input type="checkbox" checked={every} onChange={(e) => setEvery(e.currentTarget.checked)} />
									<span>Every game</span>
								</label>
								{!every &&
									games.data?.games.map((g) => (
										<label class="row" key={g.id}>
											<input
												type="checkbox"
												checked={chosen.includes(g.id)}
												onChange={(e) => {
													const on = e.currentTarget.checked;
													setChosen((c) => (on ? [...c, g.id] : c.filter((id) => id !== g.id)));
												}}
											/>
											<span>{g.name}</span>
										</label>
									))}
							</>
						)}
						<div class="row">
							<button class="btn primary" type="submit" disabled={save.busy}>
								Save
							</button>
							{s.target !== "off" && (
								<button
									class="btn"
									type="button"
									disabled={test.busy}
									onClick={() =>
										test.run(async () => {
											setResult(null);
											setResult(await api<Delivery>("/settings/export/test", { method: "POST" }));
										})
									}
								>
									Test
								</button>
							)}
						</div>
						{save.error && (
							<p class="err" role="alert">
								{save.error}
							</p>
						)}
						{test.error && (
							<p class="err" role="alert">
								{test.error}
							</p>
						)}
						<Outcome result={result} worked="The bucket took a test file, and it was deleted again." />
					</form>
					{last?.error && (
						<div class="stack" role="alert">
							<p class="err">
								The export of {games.data?.games.find((g) => g.id === last.game)?.name ?? last.game} for {last.day}{" "}
								failed: {last.error}
							</p>
							{last.fix && <pre class="fix">{last.fix}</pre>}
						</div>
					)}
					{last && (
						<p class="muted">
							Last run {new Date(last.at).toLocaleString()}: {last.files} files written for {last.day}, counting every
							game's.
						</p>
					)}
				</>
			)}
		</section>
	);
}

type AiUsage = { messages: number; input: number; output: number };
type AiSetting = {
	connected: boolean;
	/** The origin of AI_BASE_URL, or null on Workers AI. */
	provider: string | null;
	model: string;
	daily_messages: number;
	daily_messages_per_member: number;
	today: AiUsage;
	mine: AiUsage;
};

const usedToday = (u: AiUsage) =>
	`${u.messages} ${u.messages === 1 ? "message" : "messages"}, ${u.input.toLocaleString()} tokens in, ${u.output.toLocaleString()} out`;

// The agent: Workers AI through the `ai` binding or an OpenAI-compatible provider (AI_BASE_URL), the model, and how many questions a day it may answer. 0 turns it off.
function AiCard() {
	const setting = useApi<AiSetting>("/settings/ai");
	const ai = setting.data;
	const [all, setAll] = useState("");
	const [each, setEach] = useState("");
	const change = useChange();
	useEffect(() => {
		if (!ai) return;
		setAll(String(ai.daily_messages));
		setEach(String(ai.daily_messages_per_member));
	}, [ai?.daily_messages, ai?.daily_messages_per_member]);
	return (
		<section class="panel stack settings-card">
			<h2>AI</h2>
			<p>
				The agent in each game answers questions from its numbers, using your deployment's own Workers AI or an
				OpenAI-compatible provider you name. It can propose a config change, never make one.
			</p>
			{!ai ? (
				setting.loading && <p role="status">Loading…</p>
			) : (
				<>
					<p role="status">
						{ai.provider
							? `The agent uses the OpenAI-compatible provider at ${ai.provider} (the AI_BASE_URL var), with its key in the AI_API_KEY secret.`
							: ai.connected
								? "Workers AI is connected."
								: 'Workers AI is not connected. Add "ai": { "binding": "AI" } to wrangler.jsonc and deploy again, or set AI_BASE_URL to an OpenAI-compatible provider (on celld, the only way).'}
					</p>
					<p>
						Model: <code>{ai.model}</code>. Set the AI_MODEL var to change it; empty uses the default
						{ai.provider ? ", a Workers AI model your provider won't know" : ""}.
					</p>
					<form
						class="stack"
						onSubmit={(e) => {
							e.preventDefault();
							void change.run(async () => {
								await api("/settings/ai", {
									method: "PUT",
									body: { daily_messages: Number(all), daily_messages_per_member: Number(each) },
								});
								setting.reload();
							});
						}}
					>
						<label class="field">
							<span>Messages a day, whole deployment</span>
							<input
								class="input"
								type="number"
								min="0"
								max="100000"
								step="1"
								value={all}
								onInput={(e) => setAll(e.currentTarget.value)}
							/>
						</label>
						<label class="field">
							<span>Messages a day, each member</span>
							<input
								class="input"
								type="number"
								min="0"
								max="100000"
								step="1"
								value={each}
								onInput={(e) => setEach(e.currentTarget.value)}
							/>
						</label>
						<p class="sub">0 turns the agent off. The count starts again at 00:00 UTC.</p>
						<div>
							<button class="btn primary" type="submit" disabled={change.busy}>
								Save limits
							</button>
						</div>
						{change.error && (
							<p class="err" role="alert">
								{change.error}
							</p>
						)}
					</form>
					<p>Today, whole deployment: {usedToday(ai.today)}.</p>
					<p>Today, you: {usedToday(ai.mine)}.</p>
				</>
			)}
		</section>
	);
}

function NoteRow({ note, reload }: { note: Note; reload: () => void }) {
	const change = useChange();
	return (
		<article class="stack channel">
			<h3>{note.title}</h3>
			<p class="muted">
				{note.resolved_at === null
					? `Open since ${new Date(note.ts).toLocaleString()}`
					: `Resolved ${new Date(note.resolved_at).toLocaleString()}`}
			</p>
			<p>{note.body}</p>
			<Confirm
				name={note.title}
				change={change}
				run={async () => {
					await api(`/status/notes/${note.id}`, { method: "DELETE" });
					reload();
				}}
			>
				{note.resolved_at === null && (
					<button
						class="btn"
						type="button"
						disabled={change.busy}
						onClick={() =>
							change.run(async () => {
								await api(`/status/notes/${note.id}/resolve`, { method: "POST" });
								reload();
							})
						}
					>
						Resolve
					</button>
				)}
			</Confirm>
			{change.error && (
				<p class="err" role="alert">
					{change.error}
				</p>
			)}
		</article>
	);
}

function StatusPageCard({ status }: { status: Status }) {
	const page = status.data?.status_page ?? null;
	const [title, setTitle] = useState("");
	const [text, setText] = useState("");
	const toggle = useChange();
	const add = useChange();
	// Its own hostname when STATUS_HOST is set, otherwise this deployment's /status/.
	const address = page ? (page.host ? `https://${page.host}/status/` : `${location.origin}/status/`) : "";
	return (
		<section class="panel stack settings-card">
			<h2>Status page</h2>
			<p>
				A public page that shows whether event collection, remote config, the admin and the background jobs are up, with
				90 days of uptime and the incident notes below. It says nothing about any game.
			</p>
			{!page ? (
				status.loading && <p role="status">Loading…</p>
			) : (
				<>
					<label class="row">
						<input
							type="checkbox"
							checked={page.public}
							disabled={toggle.busy}
							onChange={(e) => {
								const shown = e.currentTarget.checked;
								void toggle.run(async () => {
									await api("/settings/status_page", { method: "PUT", body: { public: shown } });
									status.reload();
								});
							}}
						/>
						<span>Make the status page public</span>
					</label>
					{toggle.error && (
						<p class="err" role="alert">
							{toggle.error}
						</p>
					)}
					<p>
						{page.public || page.host ? (
							<>
								Public at{" "}
								<a class="mono" href={address} target="_blank" rel="noreferrer">
									{address}
								</a>
							</>
						) : (
							<>
								Not public. Once it is, it is at <span class="mono">{address}</span>.
							</>
						)}
					</p>
					<h3>Incident notes</h3>
					<form
						class="stack"
						onSubmit={(e) => {
							e.preventDefault();
							void add.run(async () => {
								await api("/status/notes", { method: "POST", body: { title: title.trim(), body: text.trim() } });
								setTitle("");
								setText("");
								status.reload();
							});
						}}
					>
						<label class="field">
							<span>Title</span>
							<input
								class="input"
								required
								maxLength={120}
								value={title}
								onInput={(e) => setTitle(e.currentTarget.value)}
							/>
						</label>
						<label class="field">
							<span>What happened</span>
							<textarea
								class="input"
								required
								maxLength={2000}
								rows={3}
								value={text}
								onInput={(e) => setText(e.currentTarget.value)}
							/>
						</label>
						<div class="row">
							<button class="btn primary" type="submit" disabled={add.busy}>
								Add note
							</button>
						</div>
						{add.error && (
							<p class="err" role="alert">
								{add.error}
							</p>
						)}
					</form>
					<div class="stack channel-list">
						{page.notes.length === 0 && <p>No notes yet.</p>}
						{page.notes.map((n) => (
							<NoteRow key={n.id} note={n} reload={status.reload} />
						))}
					</div>
				</>
			)}
		</section>
	);
}

/** Above every page while the database is nearly full: once it is, no new event is stored. */
export function DatabaseNotice({ bytes }: { bytes: number | null }) {
	const fill = bytes === null ? null : databaseFill(bytes);
	if (!fill?.near) return null;
	return (
		<p class="note" role="status">
			The database holds {fill.size}, and on {fill.plan} it stops at {fill.limit}. Once it is full, new events are not
			stored. <a href="#/settings">See what to do</a>
		</p>
	);
}

function DatabaseCard({ bytes }: { bytes: number | null }) {
	const fill = bytes === null ? null : databaseFill(bytes);
	if (!fill) return null;
	return (
		<section class="panel stack settings-card">
			<h2>Database</h2>
			<p>
				Every game's events share one database. It holds <b>{fill.size}</b>. Cloudflare stops it at 500 MB on Workers
				Free and at 10 GB on Workers Paid; once it is full, new events are not stored.
			</p>
			{fill.near && (
				<p class="err" role="status">
					That is more than 80% of the {fill.limit} {fill.plan} allows.
				</p>
			)}
			<p>
				To keep it from filling, set how many days a game keeps its events on its Setup page, under Keep events. The
				space of deleted events is used again. To keep older events, send them to your own bucket below first.
			</p>
		</section>
	);
}

export function SettingsPage({ bytes }: { bytes: number | null }) {
	const status = useApi<Settings>("/settings");
	return (
		<>
			<div class="head">
				<div>
					<h1>Settings</h1>
					<p class="sub">For the whole deployment: every game's alerts and reports use these.</p>
				</div>
			</div>
			<div class="stack">
				<EmailCard status={status} />
				<ChannelsCard mail={status.data?.email ?? null} />
				<DatabaseCard bytes={bytes} />
				<DataCard />
				<CurrencyCard status={status} />
				<AiCard />
				<StatusPageCard status={status} />
			</div>
		</>
	);
}

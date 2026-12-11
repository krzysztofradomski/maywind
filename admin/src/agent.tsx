// The agent chat: a drawer beside the page where a person asks about the game they are looking at. The Worker runs the
// model (src/agent.ts); this shows its answer, the steps it took, and any config change it proposes, as a diff with
// Apply and Dismiss. History stays in sessionStorage per game, so a reload keeps the conversation and closing the tab
// forgets it.
import { useEffect, useRef, useState } from "preact/hooks";
import { api, useApi } from "./lib.ts";
import { type Block, type Inline, parseMarkdown } from "./markdown.ts";
import { type Live, proposalDiff, type Rule } from "./proposal.ts";
import { Icon } from "./widgets.tsx";

type Step = { tool: string; args: Record<string, unknown>; summary: string; error?: string };
// What the Worker proposes: the config as it would be (values, and rules when they change), against the version read.
type Proposal = {
	kind: "config";
	values: Record<string, unknown>;
	rules?: Rule[];
	expected_version: number;
	summary: string;
	allowed: boolean;
};
type Card = { proposal: Proposal; state: "open" | "applied" | "dismissed"; version?: number };
type Item =
	| { role: "user"; text: string }
	| { role: "assistant"; text: string; steps: Step[]; cards: Card[] }
	| { role: "error"; text: string };
type Reply = { reply: string; steps: Step[]; proposals: Proposal[] };

const SUGGESTIONS = [
	"Where do players quit?",
	"What changed this week?",
	"Is the A/B test done?",
	"Why did revenue change?",
];

// How long to wait for an answer. A slow one takes about half a minute (six rounds of Workers AI); past this the
// request was most likely lost, and the drawer says so instead of waiting on it for good.
const ANSWER_TIMEOUT = 120_000;
const NO_ANSWER = "No answer after 2 minutes. Workers AI may be slow, or the request was lost: ask again.";
// The turns the model reads (MAX_HISTORY in src/agent.ts): the request carries no more.
const HISTORY = 8;

const key = (game: string) => `mw_agent:${game}`;
const isItems = (v: unknown): v is Item[] =>
	Array.isArray(v) &&
	v.every(
		(i: unknown) =>
			typeof i === "object" &&
			i !== null &&
			"role" in i &&
			(i.role === "user" || i.role === "error" || (i.role === "assistant" && "cards" in i && "steps" in i)),
	);
function load(game: string): Item[] {
	try {
		const saved: unknown = JSON.parse(sessionStorage.getItem(key(game)) ?? "null");
		return isItems(saved) ? saved : [];
	} catch {
		return [];
	}
}
function save(game: string, items: Item[]) {
	try {
		if (items.length) sessionStorage.setItem(key(game), JSON.stringify(items));
		else sessionStorage.removeItem(key(game));
	} catch {
		// Storage full or blocked: the chat still works, it just isn't kept.
	}
}

// --- the answer's text

function Inlines({ c }: { c: Inline[] }) {
	return (
		<>
			{c.map((n, i) =>
				n.t === "text" ? (
					n.s
				) : n.t === "code" ? (
					<code key={i}>{n.s}</code>
				) : n.t === "b" ? (
					<strong key={i}>
						<Inlines c={n.c} />
					</strong>
				) : (
					<a key={i} href={n.href}>
						<Inlines c={n.c} />
					</a>
				),
			)}
		</>
	);
}
function Items({ ordered, items }: { ordered: boolean; items: Inline[][] }) {
	const entries = items.map((item, k) => (
		<li key={k}>
			<Inlines c={item} />
		</li>
	));
	return ordered ? <ol>{entries}</ol> : <ul>{entries}</ul>;
}
function Blocks({ blocks }: { blocks: Block[] }) {
	return (
		<>
			{blocks.map((b, i) =>
				b.t === "p" ? (
					<p key={i}>
						<Inlines c={b.c} />
					</p>
				) : (
					<Items key={i} ordered={b.t === "ol"} items={b.items} />
				),
			)}
		</>
	);
}
const Answer = ({ game, text }: { game: string; text: string }) => <Blocks blocks={parseMarkdown(text, game)} />;

// --- a proposed change

function ProposalCard({ game, card, change }: { game: string; card: Card; change: (c: Card) => void }) {
	const { proposal: p } = card;
	const live = useApi<Live>(card.state === "open" ? `/games/${game}/config` : null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const rows = live.data ? proposalDiff(live.data, p) : null;
	// Published over since the agent read it: the diff is against a config the proposal wasn't made from, and the
	// config route would refuse it anyway.
	const moved = live.data && live.data.version !== p.expected_version ? live.data.version : null;
	const apply = async () => {
		setBusy(true);
		setError("");
		try {
			const body: Record<string, unknown> = {
				values: p.values,
				note: `Agent: ${p.summary}`.slice(0, 200),
				expected_version: p.expected_version,
			};
			if (p.rules) body.rules = p.rules;
			const published = await api<{ version: number }>(`/games/${game}/config`, { method: "PUT", body });
			change({ ...card, state: "applied", version: published.version });
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			const now = /at version (\d+)/.exec(message)?.[1];
			setError(
				now
					? `The config changed since this was proposed: it is at version ${now} now. Nothing was published. Ask the agent again for a fresh proposal.`
					: message,
			);
			live.reload();
		}
		setBusy(false);
	};
	return (
		<div class="proposal">
			<b>Proposed change</b>
			<p>{p.summary}</p>
			{card.state === "applied" ? (
				<p class="ok">Published as version {card.version}.</p>
			) : card.state === "dismissed" ? (
				<p class="muted">Dismissed.</p>
			) : (
				<>
					{live.error ? (
						<p class="err">Couldn't read the current config: {live.error}</p>
					) : !rows ? (
						<p class="muted">Reading the current config…</p>
					) : rows.length ? (
						<ul class="diff">
							{rows.map((r) => (
								<li key={`${r.kind}${r.name}`} class={r.kind.toLowerCase()}>
									<b>{r.kind}</b> <code>{r.name}</code>: {r.detail}
								</li>
							))}
						</ul>
					) : (
						<p class="muted">This is the same as the live config. There is nothing to apply.</p>
					)}
					{error ? (
						<p class="err" role="alert">
							{error}
						</p>
					) : (
						moved !== null && (
							<p class="err">
								The config changed since this was proposed: it is at version {moved} now, and this was made from version{" "}
								{p.expected_version}. Ask the agent again for a fresh proposal.
							</p>
						)
					)}
					{p.allowed ? (
						<div class="actions">
							<button
								type="button"
								class="btn primary small"
								disabled={busy || !rows?.length || moved !== null}
								onClick={apply}
							>
								{busy ? "Applying…" : "Apply"}
							</button>
							<button type="button" class="btn quiet small" onClick={() => change({ ...card, state: "dismissed" })}>
								Dismiss
							</button>
						</div>
					) : (
						<p class="muted">
							Your role can't change config, so this stays a suggestion. Someone who can tune this game can ask the
							agent for the same change and apply it.
						</p>
					)}
				</>
			)}
		</div>
	);
}

// --- the drawer

function Steps({ steps }: { steps: Step[] }) {
	return (
		<div class="steps">
			{steps.map((s, i) => (
				<details key={i} class={`step${s.error ? " failed" : ""}`}>
					<summary>
						{s.summary}
						{s.error && <span class="flag"> · failed</span>}
					</summary>
					<p>
						<code>{s.tool}</code> <code>{JSON.stringify(s.args)}</code>
					</p>
					{s.error && <p class="err">{s.error}</p>}
				</details>
			))}
		</div>
	);
}

function Disabled({ onClose }: { onClose: () => void }) {
	return (
		<>
			<header>
				<h2>Ask the agent</h2>
				<button type="button" class="tool" title="Close" onClick={onClose}>
					<Icon name="x" />
				</button>
			</header>
			<div class="body">
				<p>
					The agent answers questions about this game from its numbers. It runs on Workers AI or an OpenAI-compatible
					provider, and this deployment has neither.
				</p>
				<p>
					To turn it on, make sure wrangler.jsonc has the <code>"ai"</code> binding,{" "}
					<code>{'{ "binding": "AI" }'}</code>, and deploy again. Running locally, <code>pnpm run dev -- --ai</code>{" "}
					connects it to your Cloudflare account.
				</p>
				<p>
					Or set <code>AI_BASE_URL</code> to a provider's OpenAI-compatible API (OpenAI, OpenRouter, your own Ollama),
					with its key in <code>AI_API_KEY</code> and one of its models in <code>AI_MODEL</code>. celld has no Workers
					AI, so there this is the way.
				</p>
			</div>
		</>
	);
}

export function AgentDrawer({
	game,
	enabled,
	open,
	prefill,
	onClose,
}: {
	game: string;
	enabled: boolean;
	open: boolean;
	/** A question to put in the box for the person to edit; `n` changes each time, so the same text can be set again. */
	prefill: { text: string; n: number };
	onClose: () => void;
}) {
	const [items, setItems] = useState<Item[]>(() => load(game));
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const box = useRef<HTMLTextAreaElement>(null);
	const end = useRef<HTMLDivElement>(null);
	// A new chat, or another game, makes an answer still on its way stale.
	const round = useRef(0);
	useEffect(() => save(game, items), [game, items]);
	useEffect(() => {
		if (prefill.n) setDraft(prefill.text);
	}, [prefill.n, prefill.text]);
	useEffect(() => {
		if (open) box.current?.focus();
	}, [open, prefill.n]);
	useEffect(() => end.current?.scrollIntoView?.({ block: "end" }), [items, busy]);

	if (!enabled)
		return (
			<div class="agent" role="dialog" aria-label="Ask the agent" hidden={!open}>
				<Disabled onClose={onClose} />
			</div>
		);

	const send = async (question: string) => {
		const q = question.trim();
		if (!q || busy) return;
		const mine = ++round.current;
		const asked: Item[] = [...items, { role: "user", text: q }];
		setItems(asked);
		setDraft("");
		setBusy(true);
		const messages = asked
			.flatMap((i) =>
				(i.role === "user" || i.role === "assistant") && i.text
					? [{ role: i.role, content: i.text.slice(0, 4000) }]
					: [],
			)
			.slice(-HISTORY);
		let next: Item;
		try {
			const r = await api<Reply>(`/games/${game}/agent`, {
				method: "POST",
				body: { messages },
				signal: AbortSignal.timeout(ANSWER_TIMEOUT),
			});
			next = {
				role: "assistant",
				text: r.reply,
				steps: r.steps,
				cards: r.proposals.map((proposal) => ({ proposal, state: "open" })),
			};
		} catch (e) {
			const lost = e instanceof DOMException && e.name === "TimeoutError";
			next = { role: "error", text: lost ? NO_ANSWER : e instanceof Error ? e.message : String(e) };
		}
		if (mine !== round.current) return;
		setItems((now) => [...now, next]);
		setBusy(false);
	};
	const restart = () => {
		round.current++;
		setItems([]);
		setBusy(false);
		setDraft("");
	};
	const change = (at: number, c: Card, i: number) =>
		setItems((now) =>
			now.map((x, k) =>
				k === at && x.role === "assistant" ? { ...x, cards: x.cards.map((o, j) => (j === i ? c : o)) } : x,
			),
		);

	return (
		<div
			class="agent"
			role="dialog"
			aria-label="Ask the agent"
			hidden={!open}
			onKeyDown={(e) => {
				if (e.key === "Escape") onClose();
			}}
		>
			<header>
				<h2>Ask the agent</h2>
				{items.length > 0 && (
					<button type="button" class="btn quiet small" onClick={restart}>
						New chat
					</button>
				)}
				<button type="button" class="tool" title="Close" onClick={onClose}>
					<Icon name="x" />
				</button>
			</header>
			<div class="body">
				{!items.length && (
					<>
						<p class="muted">
							Ask about this game's numbers. The agent reads them with the same tools as your MCP clients, and can
							propose a config change, which you apply yourself.
						</p>
						<div class="chips">
							{SUGGESTIONS.map((s) => (
								<button key={s} type="button" class="chip" onClick={() => send(s)}>
									{s}
								</button>
							))}
						</div>
					</>
				)}
				{items.map((it, at) =>
					it.role === "user" ? (
						<div key={at} class="turn user">
							{it.text}
						</div>
					) : it.role === "error" ? (
						<div key={at} class="turn error" role="alert">
							{it.text}
						</div>
					) : (
						<div key={at} class="turn assistant">
							{it.steps.length > 0 && <Steps steps={it.steps} />}
							<Answer game={game} text={it.text} />
							{it.cards.map((c, i) => (
								<ProposalCard key={i} game={game} card={c} change={(n) => change(at, n, i)} />
							))}
						</div>
					),
				)}
				{busy && (
					<div class="turn thinking" role="status">
						Looking at your numbers…
					</div>
				)}
				<div ref={end} />
			</div>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void send(draft);
				}}
			>
				<textarea
					ref={box}
					rows={2}
					aria-label="Your question"
					placeholder="Ask about this game…"
					value={draft}
					onInput={(e) => setDraft(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
							e.preventDefault();
							void send(draft);
						}
					}}
				/>
				<button type="submit" class="btn primary" disabled={busy || !draft.trim()}>
					Send
				</button>
			</form>
		</div>
	);
}

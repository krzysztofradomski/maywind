// Channels: where Maywind's notifications go. Email goes through Cloudflare Email Service when the Worker has its
// optional EMAIL (send_email) binding, found at run time; Slack, Discord and webhooks always work. Every delivery goes
// through deliver(), which never throws: a failure comes back (and is stored on the channel) with what to do about it.
//
// Webhook addresses are checked before they are stored and again before each call (checkTarget): https only, and
// never a local, private or reserved host, since on celld the Worker can reach the operator's own network. A call
// follows no redirect and gives up after 10 seconds. Slack and Discord addresses are credentials: they are never
// listed whole, logged, or written into an error.
//
// Text from games (error messages, event and segment names) is untrusted: it is HTML-escaped in email, and Slack's
// and Discord's markup is escaped. A message's link is built by Maywind from the admin's own origin.

import { CONTROL } from "../sdk/wire.ts";
import { HttpError } from "./http.ts";
import { getSetting } from "./jobs.ts";

/** The bindings, with the Email Service binding that wrangler.jsonc ships commented out (so `wrangler types` leaves
 *  it out of Env). Present only on a deployment that added it. */
export type MailEnv = Env & { EMAIL?: SendEmail };

export type MailStatus = {
	/** Whether the Worker has the EMAIL binding. */
	binding: boolean;
	/** The From address set in Settings. */
	from: string | null;
	/** maywind@<admin host> when the admin runs on a custom domain; null on *.workers.dev and local addresses. */
	suggested: string | null;
	/** A binding and a From address: mail can go out. */
	ready: boolean;
	/** What to do to make mail ready; null once it is. */
	fix: string | null;
};

export type Message = {
	subject: string;
	/** Plain text. May hold game text: each channel escapes it for its own markup. */
	text: string;
	/** HTML for email, with game text escaped; made from text when left out. */
	html?: string;
	/** A link into the admin, on its own origin. */
	url: string;
	/** What happened, like alert.firing or test. */
	event: string;
	game: string | null;
	data?: Record<string, unknown>;
};

export const CHANNEL_KINDS = ["email", "slack", "discord", "webhook"] as const;
export type Channel = {
	id: string;
	name: string;
	kind: (typeof CHANNEL_KINDS)[number];
	target: string;
	secret: string;
};

export type Delivery = { ok: true } | { ok: false; error: string; fix: string | null };

/** SQL selecting a row's channels as channel_rows: a JSON array of the channels whose ids `<alias>.channels` (a JSON
 *  array) holds, in its order, with what deliver needs. A deleted channel is left out. */
export const channelRowsSql = (alias: string) =>
	`(SELECT json_group_array(json_object('id', c.id, 'name', c.name, 'kind', c.kind, 'target', c.target, 'secret', c.secret))
	FROM json_each(${alias}.channels) AS j JOIN channels AS c ON c.id = j.value) AS channel_rows`;

/** The channels channelRowsSql selected, at most `max`. */
export const channelRows = (rows: string, max: number) => (JSON.parse(rows) as Channel[]).slice(0, max);

const CHANNEL_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** The channel ids an alert or a report sends to, as a request sends them: a list of at most `max` ids of channels
 *  that exist, each once. Throws an HttpError (400) saying what to send; `listedAt` is the route that lists them. */
export async function checkChannelIds(
	db: D1Database,
	value: unknown,
	thing: "An alert" | "A report",
	listedAt: string,
	max: number,
): Promise<string[]> {
	const channels = value ?? [];
	if (!Array.isArray(channels) || !channels.every((id): id is string => typeof id === "string" && CHANNEL_ID.test(id)))
		throw new HttpError(400, `Send channels as a list of channel ids from GET ${listedAt}.`);
	if (channels.length > max) throw new HttpError(400, `${thing} sends to at most ${max} channels.`);
	if (new Set(channels).size !== channels.length) throw new HttpError(400, "Name each of the channels once.");
	if (channels.length) {
		const { results } = await db
			.prepare("SELECT id FROM channels WHERE id IN (SELECT value FROM json_each(?))")
			.bind(JSON.stringify(channels))
			.all<{ id: string }>();
		const missing = channels.find((id) => !results.some((r) => r.id === id));
		if (missing) throw new HttpError(400, `No channel ${missing}: GET ${listedAt} lists the channels.`);
	}
	return channels;
}

/** The settings key of the From address. */
export const MAIL_FROM = "mail:from";
export const MAX_CHANNELS = 20;
const MAX_RECIPIENTS = 20;
const TIMEOUT_MS = 10_000;

export const NO_BINDING =
	"This deployment has no Email Service binding, so it can't send email. Slack, Discord and webhooks work without it.";
export const BINDING_FIX = [
	"To send email:",
	"1. In the Cloudflare dashboard, open Email Service and onboard the domain mail will come from.",
	"2. Add this line to wrangler.jsonc (it is there, commented out, above the triggers):",
	'   "send_email": [{ "name": "EMAIL" }],',
	"   For the hosted environment, add it under env.hosted as well.",
	"3. Deploy again: pnpm run deploy.",
	"4. Come back to Settings and set From to an address on that domain.",
].join("\n");

const ADDRESS = /^[^\s@,;<>"'()[\]\\]+@[^\s@,;<>"'()[\]\\]+\.[^\s@,;<>"'()[\]\\]+$/;
/** One email address, as Maywind accepts it: no display name, no list. */
export const isAddress = (value: string) => value.length <= 254 && ADDRESS.test(value);

/** Whether mail can go out from this deployment, and if not, what to do. adminHost: the hostname the admin is on. */
export async function mailStatus(env: MailEnv, db: D1Database, adminHost: string): Promise<MailStatus> {
	const binding = !!env.EMAIL;
	const from = await getSetting(db, MAIL_FROM);
	const suggested = suggestFrom(adminHost);
	const fix = !binding
		? BINDING_FIX
		: from
			? null
			: `Choose the address mail comes from: set From to an address on a domain onboarded in Email Service${suggested ? `, like ${suggested}` : ""}.`;
	return { binding, from, suggested, ready: binding && !!from, fix };
}

function suggestFrom(host: string): string | null {
	const h = host.toLowerCase().replace(/\.$/, "");
	if (!h.includes(".") || h.startsWith("[") || /^[\d.]+$/.test(h)) return null;
	if (h.endsWith(".workers.dev") || h.endsWith(".localhost")) return null;
	return `maywind@${h}`;
}

/** Sends `msg` to the channel and records the outcome on it (last_ok, or last_error with last_fix). Never throws. */
export async function deliver(env: MailEnv, db: D1Database, ch: Channel, msg: Message): Promise<Delivery> {
	const result = await send(env, ch, msg, () => getSetting(db, MAIL_FROM));
	try {
		await recorded(db, ch.id, result).run();
	} catch (error) {
		console.error(JSON.stringify({ message: "delivery not recorded", channel: ch.id, error: String(error) }));
	}
	return result;
}

/** Sends `msg` to each channel in turn. One failing (Email Service refusing, a webhook down) never stops the rest.
 *  The From address is read once, and the outcomes are recorded in one batch: at most two D1 queries however many
 *  channels, one when none is email, and one fetch (or Email Service send) per channel. Never throws: a caller that
 *  must not send twice writes what it sent before calling this, and a failed record of the outcomes is only logged. */
export async function deliverAll(
	env: MailEnv,
	db: D1Database,
	channels: Channel[],
	msg: Message,
): Promise<(Delivery & { id: string })[]> {
	let from: Promise<string | null> | undefined;
	const fromOnce = () => {
		from ??= getSetting(db, MAIL_FROM);
		return from;
	};
	const results: (Delivery & { id: string })[] = [];
	for (const ch of channels) results.push({ id: ch.id, ...(await send(env, ch, msg, fromOnce)) });
	const writes = results.map((r) => recorded(db, r.id, r));
	if (writes.length)
		try {
			await db.batch(writes);
		} catch (error) {
			console.error(JSON.stringify({ message: "deliveries not recorded", error: String(error) }));
		}
	return results;
}

// Sends `msg` to one channel. Never throws: only a bug gets to the catch, as sendMail and post turn what they expect
// into a result. `from` reads the From address, for an email channel.
async function send(env: MailEnv, ch: Channel, msg: Message, from: () => Promise<string | null>): Promise<Delivery> {
	try {
		return ch.kind === "email"
			? await mailFrom(
					env,
					from,
					ch.target.split(",").map((a) => a.trim()),
					msg,
				)
			: await post(ch, msg);
	} catch (error) {
		// The message is not stored: it could hold the address.
		console.error(JSON.stringify({ message: "delivery failed", channel: ch.id, error: String(error) }));
		return { ok: false, error: "The delivery failed on the server. The Worker log has the details.", fix: null };
	}
}

// The write that records a delivery's outcome on its channel.
const recorded = (db: D1Database, id: string, result: Delivery) =>
	result.ok
		? db
				.prepare("UPDATE channels SET last_ok = ?, last_error = NULL, last_fix = NULL WHERE id = ?")
				.bind(Date.now(), id)
		: db.prepare("UPDATE channels SET last_error = ?, last_fix = ? WHERE id = ?").bind(result.error, result.fix, id);

/** Sends one email through Email Service from the From address in Settings. Never throws. Outside a channel (a test
 *  send, an invite) nothing is recorded. */
export const sendMail = (env: MailEnv, db: D1Database, to: string[], msg: Message): Promise<Delivery> =>
	mailFrom(env, () => getSetting(db, MAIL_FROM), to, msg);

async function mailFrom(
	env: MailEnv,
	fromOf: () => Promise<string | null>,
	to: string[],
	msg: Message,
): Promise<Delivery> {
	if (!env.EMAIL) return { ok: false, error: NO_BINDING, fix: BINDING_FIX };
	const from = await fromOf();
	if (!from)
		return {
			ok: false,
			error: "No From address is set.",
			fix: "Set From under Settings → Email to an address on a domain onboarded in Email Service.",
		};
	try {
		await env.EMAIL.send({
			from,
			to,
			// Game names may reach a subject: one line, no control characters.
			subject: clean(msg.subject).replace(/\s+/g, " ").slice(0, 200),
			text: `${msg.text}\n\n${msg.url}`,
			html: msg.html ?? htmlOf(msg),
		});
		return { ok: true };
	} catch (error) {
		return mailFailure(error, from, to);
	}
}

// Email Service's error codes, turned into what to do.
function mailFailure(error: unknown, from: string, to: string[]): Delivery {
	const code =
		error !== null && typeof error === "object" && "code" in error && typeof error.code === "string"
			? error.code
			: null;
	const message = clean(error instanceof Error ? error.message : String(error));
	const domain = from.split("@")[1];
	const fix =
		code === "E_SENDER_NOT_VERIFIED"
			? `Onboard ${domain} in Cloudflare Email Service, or set From to an address on a domain you have.`
			: code === "E_RECIPIENT_PLAN_RESTRICTED"
				? `On the Workers Free plan Email Service only sends to verified addresses. Verify ${to.join(", ")} under Email → Destination addresses, or move to Workers Paid.`
				: code === "E_RECIPIENT_NOT_ALLOWED"
					? `The binding in wrangler.jsonc restricts recipients. Remove \`allowed_destination_addresses\` or add ${to.join(", ")}.`
					: `${message.replace(/\.?$/, ".")} Check the Email Service dashboard.`;
	return { ok: false, error: code ? `${code}: ${message}` : message, fix };
}

const HTML: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Text for HTML: game text never becomes markup. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML[c]);

const htmlOf = (msg: Message) =>
	`<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5"><p>${escapeHtml(msg.text).replace(/\n/g, "<br>")}</p><p><a href="${escapeHtml(msg.url)}">Open in Maywind</a></p></body></html>`;

// Control characters out, and at most 300 characters: what is stored as a channel's error and shown as text.
const clean = (text: string) => text.replace(CONTROL, " ").trim().slice(0, 300);

// Slack's markup: &, < and > are its escapes (they also stop <!channel> and links); a backtick has no escape, so it
// becomes a look-alike.
const forSlack = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/`/g, "ˋ");
// Discord's markdown takes a backslash before any punctuation; mentions are switched off in the payload too.
const forDiscord = (text: string) => text.replace(/[\\`*_~|<>&@#[\]]/g, "\\$&");
// A link Maywind made, kept intact inside Slack's <url|label> and Discord's <url>.
const link = (url: string) => url.replace(/[<>|\s]/g, (c) => encodeURIComponent(c));

async function post(ch: Channel, msg: Message): Promise<Delivery> {
	let target: string;
	try {
		target = checkTarget(ch.kind, ch.target);
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : "The address is not allowed.",
			fix: "Delete this channel and add it again with an allowed address.",
		};
	}
	const body = JSON.stringify(
		ch.kind === "slack"
			? { text: `${forSlack(msg.text)}\n<${link(msg.url)}|Open in Maywind>` }
			: ch.kind === "discord"
				? { content: `${forDiscord(msg.text).slice(0, 1800)}\n<${link(msg.url)}>`, allowed_mentions: { parse: [] } }
				: msg,
	);
	const headers: Record<string, string> = { "content-type": "application/json", "user-agent": "Maywind" };
	if (ch.kind === "webhook") {
		// The time is signed with the body, so a receiver that refuses old timestamps can't be sent a captured call again.
		const timestamp = String(Math.floor(Date.now() / 1000));
		headers["x-maywind-event"] = msg.event;
		headers["x-maywind-timestamp"] = timestamp;
		headers["x-maywind-signature"] = `sha256=${await sign(ch.secret, `${timestamp}.${body}`)}`;
	}
	let res: Response;
	try {
		res = await fetch(target, {
			method: "POST",
			headers,
			body,
			redirect: "manual",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (error) {
		// The error's message is not kept: it can hold the address, and Slack's and Discord's are credentials.
		const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
		return timedOut
			? {
					ok: false,
					error: `The address didn't answer within ${TIMEOUT_MS / 1000} seconds.`,
					fix: "Check that the service behind the address is up, then test again.",
				}
			: {
					ok: false,
					error: "Couldn't reach the address.",
					fix: "Check that the address is right and reachable from the internet, then test again.",
				};
	}
	await res.body?.cancel();
	// With redirect: "manual" the runtime hands back the 3xx itself, unfollowed.
	if (res.status >= 300 && res.status < 400)
		return {
			ok: false,
			error: `The address answered with a redirect (${res.status}), which Maywind doesn't follow.`,
			fix: "Use the address the redirect points to: add the channel again with it.",
		};
	if (!res.ok) return { ok: false, error: `The address answered ${res.status}.`, fix: statusFix(res.status) };
	return { ok: true };
}

function statusFix(status: number): string {
	if (status === 404 || status === 410)
		return "The webhook was deleted or the address is wrong. Make a new one and add the channel again.";
	if (status === 401 || status === 403)
		return "The address refused the message. Make a new webhook, or for your own endpoint check how it verifies x-maywind-signature.";
	if (status === 429) return "The address is limiting how often it takes messages. Test again later.";
	if (status >= 500) return "The service behind the address had a problem. Test again later.";
	return "Check that the address takes a JSON POST.";
}

// The hex HMAC-SHA256 of `signed` ("<timestamp>.<body>"), keyed with the secret's text.
async function sign(secret: string, signed: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed));
	return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The longest target a channel takes, in characters. */
const MAX_TARGET = 2000;
/** The ports a webhook may post to besides https's own 443: the usual alternative. Other ports reach services that
 *  aren't web servers (SSH, Redis, an admin console) on public hosts. */
const WEBHOOK_PORTS = new Set(["", "8443"]);

/** The target as stored: an email channel's addresses joined by ", ", or the https address. Throws an HttpError (400)
 *  saying what to send instead. */
export function checkTarget(kind: Channel["kind"], target: string): string {
	if (target.length > MAX_TARGET) throw new HttpError(400, `A channel's target is at most ${MAX_TARGET} characters.`);
	if (kind === "email") {
		const list = target.split(",").map((a) => a.trim());
		if (!target.trim() || !list.every(isAddress))
			throw new HttpError(400, "Send the email addresses separated by commas, like ops@example.com, lead@example.com.");
		if (list.length > MAX_RECIPIENTS)
			throw new HttpError(400, `An email channel sends to at most ${MAX_RECIPIENTS} addresses.`);
		return list.join(", ");
	}
	const usage =
		kind === "slack"
			? "Paste the Slack incoming webhook's address, https://hooks.slack.com/services/…"
			: kind === "discord"
				? "Paste the Discord webhook's address, https://discord.com/api/webhooks/…"
				: "A webhook goes to a public https address.";
	const url = URL.parse(target.trim());
	if (url?.protocol !== "https:") throw new HttpError(400, `The address must start with https://. ${usage}`);
	if (url.username || url.password)
		throw new HttpError(
			400,
			"Leave a user name and password out of the address: put credentials in its path or query.",
		);
	// The URL parser has already turned decimal, octal and hex IPv4 forms into dotted decimal.
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (kind === "slack" && (host !== "hooks.slack.com" || url.port || !url.pathname.startsWith("/services/")))
		throw new HttpError(400, `That isn't a Slack webhook address. ${usage}`);
	if (
		kind === "discord" &&
		((host !== "discord.com" && host !== "discordapp.com") || url.port || !url.pathname.startsWith("/api/webhooks/"))
	)
		throw new HttpError(400, `That isn't a Discord webhook address. ${usage}`);
	if (kind === "webhook" && !WEBHOOK_PORTS.has(url.port))
		throw new HttpError(
			400,
			`A webhook posts only to https's own port (443) or to port 8443, not ${url.port}. ${usage}`,
		);
	if (kind === "webhook" && privateHost(host))
		throw new HttpError(
			400,
			`${host} is a local, private or reserved address. ${usage} Maywind doesn't post into the network it runs in.`,
		);
	return url.href;
}

/** What the API lists as a channel's target: email addresses as they are, a web address cut to its origin, since the
 *  rest of a Slack, Discord or webhook address is often its credential. */
export function shownTarget(kind: Channel["kind"], target: string): string {
	if (kind === "email") return target;
	const url = URL.parse(target);
	if (!url) return "…";
	const known = kind === "slack" ? "/services" : kind === "discord" ? "/api/webhooks" : "";
	return `${url.origin}${known}/…`;
}

// A hostname that isn't a public internet host: one label (localhost, intranet), a local or internal name, or an IP
// literal outside public unicast.
export function privateHost(host: string): boolean {
	if (host.startsWith("[")) return privateV6(host.slice(1, -1));
	if (!host.includes(".")) return true;
	if (/(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)) return true;
	const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	return !!v4 && privateV4(v4.slice(1).map(Number));
}

function privateV4([a, b, c]: number[]): boolean {
	return (
		a === 0 || // this network, 0.0.0.0
		a === 10 ||
		a === 127 || // loopback
		(a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
		(a === 169 && b === 254) || // link-local, cloud metadata
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 0 && (c === 0 || c === 2)) || // protocol assignments, documentation
		(a === 198 && (b === 18 || b === 19)) || // benchmarking
		(a === 198 && b === 51 && c === 100) ||
		(a === 203 && b === 0 && c === 113) || // documentation
		a >= 224 // multicast, reserved, broadcast
	);
}

// The URL parser writes IPv6 compressed and in hex (an embedded IPv4 too), so the groups can be read back as numbers.
function privateV6(address: string): boolean {
	const [head, tail] = address.includes("::") ? address.split("::") : [address, null];
	const front = head ? head.split(":") : [];
	const back = tail ? tail.split(":") : [];
	const g = [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back].map((x) =>
		Number.parseInt(x, 16),
	);
	// Only global unicast (2000::/3) is public: loopback, unspecified, link-local, unique-local and IPv4-mapped are not.
	if ((g[0] & 0xe000) !== 0x2000) return true;
	// Teredo and documentation addresses, and 6to4 wrapping a private IPv4.
	if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true;
	return g[0] === 0x2002 && privateV4([g[1] >> 8, g[1] & 255, g[2] >> 8]);
}

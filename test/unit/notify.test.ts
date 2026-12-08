// Channels (src/notify.ts): email through the optional Email Service binding, Slack, Discord and signed webhooks.
// What a delivery does on success and on failure (the failure turned into a fix, stored on the channel), which targets
// are refused (no webhook may reach the operator's own network), and how game text is escaped on the way out.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mock, test } from "node:test";
import { HttpError } from "../../src/http.ts";
import { putSetting } from "../../src/jobs.ts";
import {
	type Channel,
	checkTarget,
	deliver,
	deliverAll,
	type MailEnv,
	type Message,
	mailStatus,
} from "../../src/notify.ts";
import { env, oneRow, useWorker } from "../worker.ts";

useWorker();

type Sent = EmailMessage | EmailMessageBuilder;
// An Email Service binding that records what it was asked to send, or refuses with an Email Service error code.
function mailer(code?: string): { binding: SendEmail; sent: Sent[] } {
	const sent: Sent[] = [];
	return {
		sent,
		binding: {
			send: async (m: Sent): Promise<EmailSendResult> => {
				if (code) throw Object.assign(new Error(`refused: ${code}`), { code });
				sent.push(m);
				return { messageId: `m${sent.length}` };
			},
		},
	};
}
const withMail = (binding: SendEmail): MailEnv => ({ ...env, EMAIL: binding });

let made = 0;
// A channel row as the API would store it.
async function channel(kind: Channel["kind"], target: string): Promise<Channel> {
	const ch: Channel = { id: `ch_test${++made}`, name: `${kind} ${made}`, kind, target, secret: `secret-${made}` };
	await env.DB.prepare("INSERT INTO channels (id, name, kind, target, secret, created_at) VALUES (?, ?, ?, ?, ?, 0)")
		.bind(ch.id, ch.name, ch.kind, ch.target, ch.secret)
		.run();
	return ch;
}
const stored = (id: string) =>
	oneRow<{ last_ok: number | null; last_error: string | null; last_fix: string | null }>(
		"SELECT last_ok, last_error, last_fix FROM channels WHERE id = ?",
		id,
	);

const message = (text = "Day-1 retention fell to 21%."): Message => ({
	subject: "Retention fell",
	text,
	url: "https://maywind.example.com/#/g/A/overview",
	event: "alert.firing",
	game: "A",
});

// What fetch was called with, for each call, while `answer` decides the reply.
function fetches(answer: (url: string) => Response | Promise<Response> = () => new Response("ok")) {
	const calls: { url: string; init: RequestInit; body: string }[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		calls.push({ url, init, body: typeof init.body === "string" ? init.body : "" });
		return answer(url);
	});
	return { calls, restore: () => fake.mock.restore() };
}

// --- Email Service

test("mailStatus without a binding says how to add one", async () => {
	const status = await mailStatus(env, env.DB, "maywind.example.com");
	assert.equal(status.binding, false);
	assert.equal(status.ready, false);
	assert.equal(status.from, null);
	assert.ok(status.fix);
	assert.match(status.fix, /"send_email": \[\{ "name": "EMAIL" \}\]/);
	assert.match(status.fix, /wrangler\.jsonc/);
	assert.match(status.fix, /Email Service/);
});

test("mailStatus suggests maywind@ the custom domain and nothing on workers.dev", async () => {
	const suggested = async (host: string) => (await mailStatus(env, env.DB, host)).suggested;
	assert.equal(await suggested("maywind.example.com"), "maywind@maywind.example.com");
	assert.equal(await suggested("maywind.someone.workers.dev"), null);
	assert.equal(await suggested("localhost"), null);
	assert.equal(await suggested("127.0.0.1"), null);
	assert.equal(await suggested("x"), null);
});

test("mailStatus with a binding asks for From, and is ready once From is set", async (t) => {
	t.after(() => putSetting(env.DB, "mail:from", null));
	const mail = withMail(mailer().binding);
	const unset = await mailStatus(mail, env.DB, "maywind.example.com");
	assert.deepEqual([unset.binding, unset.ready, unset.from], [true, false, null]);
	assert.match(unset.fix ?? "", /From/);
	assert.match(unset.fix ?? "", /maywind@maywind\.example\.com/);
	await putSetting(env.DB, "mail:from", "alerts@game.example");
	assert.deepEqual(await mailStatus(mail, env.DB, "maywind.example.com"), {
		binding: true,
		from: "alerts@game.example",
		suggested: "maywind@maywind.example.com",
		ready: true,
		fix: null,
	});
});

test("an email channel sends from the From address to every address, with the game's text escaped", async (t) => {
	t.after(() => putSetting(env.DB, "mail:from", null));
	await putSetting(env.DB, "mail:from", "alerts@game.example");
	const { binding, sent } = mailer();
	const ch = await channel("email", "ops@example.com, lead@example.com");
	const result = await deliver(withMail(binding), env.DB, ch, message('Errors: <img src=x onerror="alert(1)"> & more'));
	assert.deepEqual(result, { ok: true });
	assert.equal(sent.length, 1);
	const m = sent[0] as EmailMessageBuilder;
	assert.equal(m.from, "alerts@game.example");
	assert.deepEqual(m.to, ["ops@example.com", "lead@example.com"]);
	assert.equal(m.subject, "Retention fell");
	assert.match(m.text ?? "", /<img src=x/, "the text part is plain text");
	assert.match(m.text ?? "", /https:\/\/maywind\.example\.com\/#\/g\/A\/overview/);
	assert.ok(!(m.html ?? "").includes("<img"), m.html);
	assert.match(m.html ?? "", /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; more/);
	assert.match(m.html ?? "", /<a href="https:\/\/maywind\.example\.com\/#\/g\/A\/overview">/);
	const row = await stored(ch.id);
	assert.ok(row.last_ok);
	assert.equal(row.last_error, null);
});

test("an E_SENDER_NOT_VERIFIED failure is stored on the channel with its fix", async (t) => {
	t.after(() => putSetting(env.DB, "mail:from", null));
	await putSetting(env.DB, "mail:from", "alerts@game.example");
	const ch = await channel("email", "ops@example.com");
	const result = await deliver(withMail(mailer("E_SENDER_NOT_VERIFIED").binding), env.DB, ch, message());
	const fix = "Onboard game.example in Cloudflare Email Service, or set From to an address on a domain you have.";
	assert.equal(result.ok, false);
	assert.ok(!result.ok);
	assert.match(result.error, /E_SENDER_NOT_VERIFIED/);
	assert.equal(result.fix, fix);
	const row = await stored(ch.id);
	assert.equal(row.last_ok, null);
	assert.match(row.last_error ?? "", /E_SENDER_NOT_VERIFIED/);
	assert.equal(row.last_fix, fix);
});

test("each Email Service refusal code has its own fix, and an unknown one points at the dashboard", async (t) => {
	t.after(() => putSetting(env.DB, "mail:from", null));
	await putSetting(env.DB, "mail:from", "alerts@game.example");
	const ch = await channel("email", "ops@example.com");
	const fixFor = async (code: string) => {
		const r = await deliver(withMail(mailer(code).binding), env.DB, ch, message());
		assert.ok(!r.ok);
		return r.fix;
	};
	assert.equal(
		await fixFor("E_RECIPIENT_PLAN_RESTRICTED"),
		"On the Workers Free plan Email Service only sends to verified addresses. Verify ops@example.com under Email → Destination addresses, or move to Workers Paid.",
	);
	assert.equal(
		await fixFor("E_RECIPIENT_NOT_ALLOWED"),
		"The binding in wrangler.jsonc restricts recipients. Remove `allowed_destination_addresses` or add ops@example.com.",
	);
	assert.match(
		(await fixFor("E_SOMETHING_NEW")) ?? "",
		/refused: E_SOMETHING_NEW.*Check the Email Service dashboard\./,
	);
});

test("an email channel without the binding, or without From, fails with the fix rather than throwing", async (t) => {
	const ch = await channel("email", "ops@example.com");
	const none = await deliver(env, env.DB, ch, message());
	assert.ok(!none.ok);
	assert.match(none.fix ?? "", /"send_email"/);
	t.after(() => putSetting(env.DB, "mail:from", null));
	const noFrom = await deliver(withMail(mailer().binding), env.DB, ch, message());
	assert.ok(!noFrom.ok);
	assert.match(noFrom.fix ?? "", /From/);
});

// Review focus 3: Email Service refusing a send shows on that channel as a fix, and the others still get the message.
test("when Email Service refuses, the email channel shows the fix and every other channel still gets the message", async (t) => {
	t.after(() => putSetting(env.DB, "mail:from", null));
	await putSetting(env.DB, "mail:from", "alerts@game.example");
	const email = await channel("email", "ops@example.com");
	const slack = await channel("slack", "https://hooks.slack.com/services/T0/B0/abc");
	const hook = await channel("webhook", "https://hooks.example.com/maywind");
	const net = fetches();
	t.after(net.restore);
	const results = await deliverAll(
		withMail(mailer("E_RECIPIENT_PLAN_RESTRICTED").binding),
		env.DB,
		[email, slack, hook],
		message(),
	);
	assert.deepEqual(
		results.map((r) => [r.id, r.ok]),
		[
			[email.id, false],
			[slack.id, true],
			[hook.id, true],
		],
	);
	assert.deepEqual(
		net.calls.map((c) => c.url),
		["https://hooks.slack.com/services/T0/B0/abc", "https://hooks.example.com/maywind"],
	);
	assert.match((await stored(email.id)).last_fix ?? "", /Verify ops@example.com/);
	assert.ok((await stored(slack.id)).last_ok);
	assert.ok((await stored(hook.id)).last_ok);
});

// --- targets

test("a webhook to http://10.0.0.1 or localhost is refused", () => {
	for (const target of [
		"http://example.com/hook",
		"http://10.0.0.1/hook",
		"https://10.0.0.1/hook",
		"https://localhost/hook",
		"https://localhost./hook",
		"https://foo.localhost/hook",
		"https://127.0.0.1/",
		"https://127.1/",
		"https://0x7f.1/",
		"https://2130706433/",
		"https://017700000001/",
		"https://[::1]/",
		"https://[::]/",
		"https://169.254.169.254/latest/meta-data",
		"https://192.168.1.1/",
		"https://172.16.0.1/",
		"https://172.31.255.255/",
		"https://100.64.0.1/",
		"https://0.0.0.0/",
		"https://255.255.255.255/",
		"https://224.0.0.1/",
		"https://printer.local/",
		"https://db.internal/",
		"https://intranet/",
		"https://[fe80::1]/",
		"https://[fd00::1]/",
		"https://[fc00::1]/",
		"https://[::ffff:127.0.0.1]/",
		"https://[::ffff:10.0.0.1]/",
		"https://[::ffff:169.254.169.254]/",
		"https://user:password@example.com/hook",
		"ftp://example.com/hook",
		"not an address",
		"",
	])
		assert.throws(
			() => checkTarget("webhook", target),
			(e) => e instanceof HttpError && e.status === 400 && e.message.length > 20,
			target,
		);
	assert.equal(checkTarget("webhook", "https://hooks.example.com/maywind"), "https://hooks.example.com/maywind");
	assert.equal(checkTarget("webhook", "https://93.184.216.34/hook"), "https://93.184.216.34/hook");
	assert.equal(checkTarget("webhook", "https://[2606:4700::1111]/hook"), "https://[2606:4700::1111]/hook");
	assert.equal(checkTarget("webhook", "https://172.32.0.1/hook"), "https://172.32.0.1/hook");
});

test("a webhook posts only to the default https port or 8443", () => {
	assert.equal(checkTarget("webhook", "https://hooks.example.com:443/a"), "https://hooks.example.com/a");
	assert.equal(checkTarget("webhook", "https://hooks.example.com:8443/a"), "https://hooks.example.com:8443/a");
	for (const target of [
		"https://hooks.example.com:22/a",
		"https://hooks.example.com:6379/a",
		"https://hooks.example.com:8080/a",
		"https://hooks.example.com:80/a",
	])
		assert.throws(
			() => checkTarget("webhook", target),
			(e) => e instanceof HttpError && e.status === 400 && /port/.test(e.message),
			target,
		);
});

test("a channel's target is at most 2000 characters", () => {
	const long = `https://hooks.example.com/${"a".repeat(2000)}`;
	for (const kind of ["webhook", "slack", "discord", "email"] as const)
		assert.throws(
			() => checkTarget(kind, long),
			(e) => e instanceof HttpError && e.status === 400 && /2000 characters/.test(e.message),
			kind,
		);
	const fits = `https://hooks.example.com/${"a".repeat(1974)}`;
	assert.equal(fits.length, 2000);
	assert.equal(checkTarget("webhook", fits), fits);
});

test("Slack and Discord targets must be their own webhook addresses", () => {
	assert.equal(
		checkTarget("slack", "https://hooks.slack.com/services/T0/B0/abc"),
		"https://hooks.slack.com/services/T0/B0/abc",
	);
	assert.equal(
		checkTarget("discord", "https://discord.com/api/webhooks/1/abc"),
		"https://discord.com/api/webhooks/1/abc",
	);
	assert.equal(
		checkTarget("discord", "https://discordapp.com/api/webhooks/1/abc"),
		"https://discordapp.com/api/webhooks/1/abc",
	);
	for (const [kind, target] of [
		["slack", "http://hooks.slack.com/services/T0/B0/abc"],
		["slack", "https://hooks.slack.com.example.com/services/T0/B0/abc"],
		["slack", "https://example.com/services/T0/B0/abc"],
		["slack", "https://hooks.slack.com/other"],
		["discord", "https://discord.com/other"],
		["discord", "https://example.com/api/webhooks/1/abc"],
		["discord", "http://discord.com/api/webhooks/1/abc"],
	] as const)
		assert.throws(() => checkTarget(kind, target), HttpError, `${kind} ${target}`);
});

test("an email channel takes up to 20 valid addresses", () => {
	assert.equal(checkTarget("email", " ops@example.com ,lead@example.org"), "ops@example.com, lead@example.org");
	const many = Array.from({ length: 21 }, (_, i) => `p${i}@example.com`).join(",");
	assert.equal(checkTarget("email", many.split(",").slice(0, 20).join(",")).split(", ").length, 20);
	for (const target of [many, "", "not-an-address", "ops@example.com,,", "a b@example.com", "<x>@example.com"])
		assert.throws(() => checkTarget("email", target), HttpError, target);
});

// --- Slack, Discord and webhooks

test("webhook bodies are signed with the channel secret", async (t) => {
	const hook = await channel("webhook", "https://hooks.example.com/signed");
	const net = fetches();
	t.after(net.restore);
	assert.deepEqual(await deliver(env, env.DB, hook, message()), { ok: true });
	const [call] = net.calls;
	assert.equal(call.init.method, "POST");
	const headers = new Headers(call.init.headers);
	assert.equal(headers.get("content-type"), "application/json");
	// The timestamp is signed with the body, so a captured request can't be replayed later as new.
	const timestamp = headers.get("x-maywind-timestamp") ?? "";
	assert.match(timestamp, /^\d{10}$/);
	assert.ok(Math.abs(Number(timestamp) - Date.now() / 1000) < 60, timestamp);
	const expected = createHmac("sha256", hook.secret).update(`${timestamp}.${call.body}`).digest("hex");
	assert.equal(headers.get("x-maywind-signature"), `sha256=${expected}`);
	assert.deepEqual(JSON.parse(call.body), message());
});

test("a redirect from a webhook is a failure, and is not followed", async (t) => {
	const hook = await channel("webhook", "https://hooks.example.com/moved");
	const net = fetches(() => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/" } }));
	t.after(net.restore);
	const result = await deliver(env, env.DB, hook, message());
	assert.ok(!result.ok);
	assert.match(result.error, /redirect/i);
	assert.equal(net.calls.length, 1);
	assert.equal(net.calls[0].init.redirect, "manual");
	assert.ok(net.calls[0].init.signal instanceof AbortSignal, "a timeout");
	assert.match((await stored(hook.id)).last_error ?? "", /redirect/i);
});

test("a failed Slack call stores the error, never the webhook address", async (t) => {
	const slack = await channel("slack", "https://hooks.slack.com/services/T0/B0/very-secret-token");
	const net = fetches((url) => {
		throw new TypeError(`fetch failed for ${url}`);
	});
	t.after(net.restore);
	const failed = await deliver(env, env.DB, slack, message());
	assert.ok(!failed.ok);
	const row = await stored(slack.id);
	for (const text of [failed.error, failed.fix ?? "", row.last_error ?? "", row.last_fix ?? ""]) {
		assert.ok(!text.includes("very-secret-token"), text);
		assert.ok(!text.includes("hooks.slack.com/services"), text);
	}
	net.restore();
	const gone = fetches(() => new Response("no_service", { status: 404 }));
	t.after(gone.restore);
	const refused = await deliver(env, env.DB, slack, message());
	assert.ok(!refused.ok);
	assert.match(refused.error, /404/);
	assert.ok(refused.fix);
});

test("Slack text escapes <script> from an error message", async (t) => {
	const slack = await channel("slack", "https://hooks.slack.com/services/T0/B0/escape");
	const net = fetches();
	t.after(net.restore);
	await deliver(env, env.DB, slack, message("New error: <script>alert(1)</script> & `rm -rf` <!channel>"));
	const { text } = JSON.parse(net.calls[0].body) as { text: string };
	assert.ok(!text.includes("<script>"), text);
	assert.ok(!text.includes("<!channel>"), text);
	assert.ok(!text.includes("`"), text);
	assert.match(text, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; /);
	assert.match(text, /<https:\/\/maywind\.example\.com\/#\/g\/A\/overview\|Open in Maywind>/);
});

test("Discord content escapes markdown and mentions, and pings no one", async (t) => {
	const discord = await channel("discord", "https://discord.com/api/webhooks/1/escape");
	const net = fetches();
	t.after(net.restore);
	await deliver(env, env.DB, discord, message("New error: <script>x</script> `code` @everyone & **bold**"));
	const body = JSON.parse(net.calls[0].body) as { content: string; allowed_mentions: { parse: string[] } };
	assert.deepEqual(body.allowed_mentions, { parse: [] });
	assert.ok(!/(^|[^\\])[<`*@&]/.test(body.content.split("\n")[0]), body.content);
	assert.match(body.content, /\\<script\\>x\\<\/script\\> \\`code\\` \\@everyone \\& \\\*\\\*bold\\\*\\\*/);
	assert.match(body.content, /https:\/\/maywind\.example\.com\/#\/g\/A\/overview/);
});

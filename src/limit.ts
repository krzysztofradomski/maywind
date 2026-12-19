// Rate limits. On Cloudflare the ratelimits bindings in wrangler.jsonc decide. Where there are none (celld, which
// runs this Worker on your own machines), a counter in the isolate stands in, with the same limits.

import { EVENTS_RATE } from "./refusals.ts";

type Rule = { limit: number; period: number };
// Must match wrangler.jsonc's ratelimits (a test checks).
export const EVENTS: Rule = EVENTS_RATE; // per project key, across all players of that game
export const SIGN_IN: Rule = { limit: 10, period: 60 }; // sign-in tries per address
// Sign-in tries per member email, from any address: many addresses can't multiply the tries at one account. More
// generous than SIGN_IN. Strangers who keep trying can hold up a member's sign-in, though not in a browser the member
// has signed in from before, which has a count of its own (knownBrowser in src/auth.ts); the owner keeps the admin token.
export const SIGN_IN_ACCOUNT: Rule = { limit: 30, period: 60 };
export const SHARE_REQUESTS: Rule = { limit: 300, period: 60 }; // requests with a share link, per address
// Event and config requests per game key and sender (an address, or an IPv6 /56), counted before EVENTS: a few
// senders can't use up a game's limit, which is 20 of these shares (EVENTS_RATE in src/refusals.ts).
export const PER_SOURCE: Rule = { limit: 250, period: 10 };

// ponytail: a fixed window per isolate, so on N celld nodes a key gets up to N times the limit. Put a limit in the
// TLS proxy as well, or a Durable Object counter here, if that ever matters.
// Most keys a limit counts at once. When full, the oldest count makes room: memory stays bounded and a flood of new
// keys locks nobody out. A dropped key just starts over, as each new address would anyway.
export const CAP = 10_000;
// One set of counts per limit, so a flood on one can't push another's counts out. Each set is kept in the order its
// periods started (a restarted period moves to the back), so finished counts and the oldest one are at the front.
const byRule = new WeakMap<Rule, Map<string, { start: number; n: number }>>();

export async function allowed(
	binding: RateLimit | undefined,
	key: string,
	rule: Rule,
	now = Date.now(),
): Promise<boolean> {
	if (binding) return (await binding.limit({ key })).success;
	const ms = rule.period * 1000;
	let counts = byRule.get(rule);
	if (!counts) {
		counts = new Map();
		byRule.set(rule, counts);
	}
	// Finished counts are at the front: drop them and stop at the first that still runs.
	for (const [k, c] of counts) {
		if (now - c.start < ms) break;
		counts.delete(k);
	}
	const c = counts.get(key);
	if (c) return ++c.n <= rule.limit;
	for (const oldest of counts.keys()) {
		if (counts.size < CAP) break;
		counts.delete(oldest);
	}
	counts.set(key, { start: now, n: 1 });
	return true;
}

// An IPv6 caller's /64: one host usually holds a whole /64, so counting its addresses one by one would give it
// endless fresh tries. The per-sender event limit counts a /56, since a home or a host is often given a whole /56 and
// would otherwise count as 256 senders. An IPv4 address, plain or written as IPv6 (::ffff:198.51.100.4), stays itself.
function network(address: string, prefix: 56 | 64): string {
	const ip = address.split("%")[0].toLowerCase(); // drop an interface name (fe80::1%eth0)
	if (!ip.includes(":")) return ip;
	const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
	if (v4) return v4;
	const [head, tail = ""] = ip.split("::");
	const part = (s: string) => s.split(":").filter(Boolean);
	const groups = ip.includes("::")
		? [...part(head), ...Array(Math.max(0, 8 - part(head).length - part(tail).length)).fill("0"), ...part(tail)]
		: part(ip);
	const hex = groups.slice(0, 4).map((g) => Number.parseInt(g, 16));
	if (prefix === 56) hex[3] &= 0xff00;
	return `${hex.map((g) => g.toString(16)).join(":")}::/${prefix}`;
}

// The caller, only ever used as a counter key: an address, or for IPv6 its /64. cf-connecting-ip is believed only
// on Cloudflare (where its rate limit binding exists): anywhere else a client can send its own. Off Cloudflare, the
// TLS proxy in front of celld appends the address it saw to x-forwarded-for; anything before that came from the
// client and can be made up.
export function clientAddress(req: Request, onCloudflare: boolean, v6Prefix: 56 | 64 = 64): string {
	const address =
		(onCloudflare ? req.headers.get("cf-connecting-ip") : null) ??
		req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
	return address ? network(address, v6Prefix) : "local";
}

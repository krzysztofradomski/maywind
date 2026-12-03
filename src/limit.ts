// Rate limits. On Cloudflare the ratelimits bindings in wrangler.jsonc decide. Where there are none (celld, which
// runs this Worker on your own machines), a counter in the isolate stands in, with the same limits.

type Rule = { limit: number; period: number };
// Must match wrangler.jsonc's ratelimits (a test checks).
export const EVENTS: Rule = { limit: 1000, period: 10 }; // per project key, across all players of that game
export const SIGN_IN: Rule = { limit: 10, period: 60 }; // sign-in tries per address

// ponytail: a fixed window per isolate, so on N celld nodes a key gets up to N times the limit. Put a limit in the
// TLS proxy as well, or a Durable Object counter here, if that ever matters.
const counts = new Map<string, { start: number; n: number }>();

export async function allowed(
	binding: RateLimit | undefined,
	key: string,
	{ limit, period }: Rule,
	now = Date.now(),
): Promise<boolean> {
	if (binding) return (await binding.limit({ key })).success;
	const ms = period * 1000;
	// Sign-in keys are addresses, so there is no bound on how many: drop finished periods once there are many.
	if (counts.size > 10_000) for (const [k, c] of counts) if (now - c.start >= ms) counts.delete(k);
	const c = counts.get(key);
	if (!c || now - c.start >= ms) {
		counts.set(key, { start: now, n: 1 });
		return true;
	}
	return ++c.n <= limit;
}

// The caller's address, only ever used as a counter key. cf-connecting-ip is believed only on Cloudflare (where its
// rate limit binding exists): anywhere else a client can send its own. Off Cloudflare, the TLS proxy in front of
// celld appends the address it saw to x-forwarded-for; anything before that came from the client and can be made up.
export const clientAddress = (req: Request, onCloudflare: boolean) =>
	(onCloudflare ? req.headers.get("cf-connecting-ip") : null) ??
	req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ??
	"local";

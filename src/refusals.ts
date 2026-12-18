// What only the Worker and the admin need beyond the wire format. Kept out of sdk/wire.ts because the SDK build inlines
// that file in full, so everything in it ships to every game.
import { MAX_EVENTS, MAX_EXPERIMENTS } from "../sdk/wire.ts";

// What the Worker enforces beyond the event format, shared so the Setup page's advice quotes the real numbers.
/** The longest a name, item or field name may be (the `{1,64}` of NAME). */
export const NAME_MAX = 64;
/** Offline queues can hold events this long; older ones are refused. */
export const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
/** An event stamped further ahead than this (a fast clock) is refused. */
export const MAX_SKEW_MS = 3600 * 1000;
/** The rate limit on a game's key: this many requests per period (seconds), a backstop that many senders would have to
 *  reach together (20 times one sender's share, PER_SOURCE in src/limit.ts). src/limit.ts uses it, and wrangler.jsonc
 *  has the same (a test checks). */
export const EVENTS_RATE = { limit: 5000, period: 10 };

/** Every reason the Worker can count a refused batch under on a game's health (a refusal whose key is unknown, "bad key"
 *  and "body must be an object", is nobody's and never counted). The Setup page has a fix for each. */
export const REFUSAL_REASONS: readonly string[] = [
	"bad event type",
	"bad name",
	"bad item",
	"bad status",
	"bad value",
	"bad n",
	"bad error message",
	"detail is only for errors",
	"bad detail",
	"business needs a value >= 0",
	"business needs an ISO 4217 currency",
	"resource needs a value > 0",
	"perf needs a value >= 0",
	"too many fields",
	"bad field name",
	"bad field value",
	"bad event",
	"bad ts",
	"old timestamp",
	"too far in the future",
	"bad install",
	"bad session",
	"bad platform",
	"bad runtime",
	"bad version",
	`events must be 1-${MAX_EVENTS} items`,
	"bad ab",
	`ab: at most ${MAX_EXPERIMENTS} experiments`,
	"rate limited",
	"key mismatch",
];

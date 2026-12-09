// Sign-in through Cloudflare Access. With ACCESS_TEAM_DOMAIN and ACCESS_AUD set, an Access application in front of the
// admin's address decides who gets in (Google, GitHub, a one-time PIN by email...), and adds a signed token to every
// request it lets through. The Worker checks that token against the team's published keys and reads its email; there
// are no passwords, and no sessions of the Worker's own. API tokens and the admin token, sent as Bearer headers, are
// for scripts and agents and work as before.

// The team's public keys, per team domain: kept for an hour, and fetched again for a key id not seen yet (Access
// rotates its keys), though at most once a minute, so made-up key ids can't make every request fetch them.
const KEEP = 60 * 60 * 1000;
const REFETCH = 60 * 1000;
type Key = { kid?: string; kty?: string; n?: string; e?: string };
const teamKeys = new Map<string, { at: number; keys: Key[] }>();

/** The team domain as a bare hostname: it may be written as an address. */
const teamDomain = (env: Env) => (env.ACCESS_TEAM_DOMAIN ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");

export const accessOn = (env: Env): boolean => teamDomain(env) !== "" && (env.ACCESS_AUD ?? "") !== "";

/** Where the admin's sign-out sends the browser: Access ends its own session there. */
export const ACCESS_LOGOUT = "/cdn-cgi/access/logout";
export const ACCESS_ONLY =
	"This deployment signs in through Cloudflare Access: open Maywind at the address your Access application protects.";

const bytes = (part: string) =>
	Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
function decoded(part: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(new TextDecoder().decode(bytes(part)));
		return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

async function keyFor(domain: string, kid: string): Promise<Key | undefined> {
	const cached = teamKeys.get(domain);
	const found = cached && Date.now() - cached.at < KEEP ? cached.keys.find((k) => k.kid === kid) : undefined;
	if (found || (cached && Date.now() - cached.at < REFETCH)) return found;
	let body: { keys?: unknown };
	try {
		const res = await fetch(`https://${domain}/cdn-cgi/access/certs`);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		body = await res.json();
	} catch (e) {
		// Not signed in rather than a server error; the keys are asked for again in a minute.
		console.error(JSON.stringify({ message: "access keys fetch failed", domain, error: String(e) }));
		teamKeys.set(domain, { at: Date.now() - KEEP + REFETCH, keys: cached?.keys ?? [] });
		return cached?.keys.find((k) => k.kid === kid);
	}
	const keys = Array.isArray(body.keys) ? (body.keys as Key[]) : [];
	teamKeys.set(domain, { at: Date.now(), keys });
	return keys.find((k) => k.kid === kid);
}

/** The email of whoever Access let through, lowercased; null when Access is off, or the request's token is missing,
 *  isn't for this application, is out of date, isn't signed by the team, or stands for a service token. */
export async function accessEmail(req: Request, env: Env): Promise<string | null> {
	if (!accessOn(env)) return null;
	const parts = (req.headers.get("cf-access-jwt-assertion") ?? "").split(".");
	if (parts.length !== 3) return null;
	const [head, payload, signature] = parts;
	const header = decoded(head);
	const claims = decoded(payload);
	if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return null;
	const domain = teamDomain(env);
	const key = await keyFor(domain, header.kid);
	if (key?.kty !== "RSA" || !key.n || !key.e) return null;
	let valid = false;
	try {
		const verifier = await crypto.subtle.importKey(
			"jwk",
			{ kty: "RSA", n: key.n, e: key.e, alg: "RS256", ext: true },
			{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
			false,
			["verify"],
		);
		valid = await crypto.subtle.verify(
			"RSASSA-PKCS1-v1_5",
			verifier,
			bytes(signature),
			new TextEncoder().encode(`${head}.${payload}`),
		);
	} catch {
		return null;
	}
	const now = Date.now() / 1000;
	const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	if (
		!valid ||
		!aud.includes(env.ACCESS_AUD) ||
		claims.iss !== `https://${domain}` ||
		typeof claims.exp !== "number" ||
		claims.exp <= now ||
		(typeof claims.nbf === "number" && claims.nbf > now + 60) ||
		typeof claims.email !== "string" ||
		!claims.email.includes("@")
	)
		return null;
	return claims.email.trim().toLowerCase();
}

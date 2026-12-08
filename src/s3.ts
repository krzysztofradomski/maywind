// Any S3-compatible bucket, for the daily export (src/jobs/export.ts): Amazon S3, R2's S3 API, Google Cloud Storage's
// XML API with HMAC keys, MinIO. Two calls, put and delete, signed with AWS Signature Version 4 in the Authorization
// header (WebCrypto's HMAC and SHA-256, no SDK). The payload's hash is always signed, never UNSIGNED-PAYLOAD.
//
// Addresses are path-style (endpoint/bucket/key), which every one of those stores serves. The key id and secret come
// from Worker secrets and never go into an error, a log or a reply. A call follows no redirect (S3 answers a wrong
// region with one, and following it could reach any host) and gives up after 30 seconds.

export type S3Target = { endpoint: string; bucket: string; region: string; keyId: string; secret: string };

/** An S3 error reply: its <Code> and <Message>, and the HTTP status. */
export class S3Error extends Error {
	override name = "S3Error";
	readonly code: string;
	readonly status: number;
	constructor(code: string, message: string, status: number) {
		super(message ? `${code}: ${message}` : code);
		this.code = code;
		this.status = status;
	}
}

const TIMEOUT_MS = 30_000;
const encoder = new TextEncoder();
/** Text as UTF-8 bytes over an ArrayBuffer of their own, as WebCrypto and fetch take them. */
export const utf8 = (text: string) => new Uint8Array(encoder.encode(text));

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data: Uint8Array<ArrayBuffer>) => hex(await crypto.subtle.digest("SHA-256", data));
async function hmac(key: Uint8Array<ArrayBuffer> | ArrayBuffer, text: string): Promise<ArrayBuffer> {
	const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return crypto.subtle.sign("HMAC", k, utf8(text));
}

// RFC 3986 encoding as SigV4 wants it: everything but A-Z a-z 0-9 - . _ ~ is percent-encoded.
const uriEncode = (text: string) =>
	encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers that sign `req` for `t` as of `now`: the request's own, x-amz-date, x-amz-content-sha256 (the
 *  payload's hash) and authorization. Host is signed but left out: fetch sets it. */
export async function signV4(
	req: { method: string; url: URL; headers: Record<string, string>; body: Uint8Array<ArrayBuffer> | null },
	t: S3Target,
	now: Date,
): Promise<Record<string, string>> {
	const amzDate = now
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}/, "");
	const date = amzDate.slice(0, 8);
	const payload = await sha256(req.body ?? new Uint8Array());
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(req.headers)) headers[name.toLowerCase()] = value.trim();
	headers["x-amz-date"] = amzDate;
	headers["x-amz-content-sha256"] = payload;
	const signed: Record<string, string> = { ...headers, host: req.url.host };
	const names = Object.keys(signed).sort();
	const path = req.url.pathname
		.split("/")
		.map((segment) => uriEncode(decodeURIComponent(segment)))
		.join("/");
	const query = [...req.url.searchParams]
		.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`)
		.sort()
		.join("&");
	const canonical = [
		req.method,
		path,
		query,
		...names.map((n) => `${n}:${signed[n]}`),
		"",
		names.join(";"),
		payload,
	].join("\n");
	const scope = `${date}/${t.region}/s3/aws4_request`;
	const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256(utf8(canonical))].join("\n");
	let key: ArrayBuffer = await hmac(utf8(`AWS4${t.secret}`), date);
	for (const part of [t.region, "s3", "aws4_request"]) key = await hmac(key, part);
	const signature = hex(await hmac(key, toSign));
	headers.authorization = `AWS4-HMAC-SHA256 Credential=${t.keyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}`;
	return headers;
}

/** The object's address: path-style, each segment of the key encoded. */
function objectUrl(t: S3Target, key: string): URL {
	const path = [t.bucket, ...key.split("/")].map(uriEncode).join("/");
	return new URL(`${t.endpoint.replace(/\/+$/, "")}/${path}`);
}

async function call(
	t: S3Target,
	method: "PUT" | "DELETE",
	key: string,
	body: Uint8Array<ArrayBuffer> | null,
	type?: string,
) {
	const url = objectUrl(t, key);
	const headers = await signV4({ method, url, headers: type ? { "content-type": type } : {}, body }, t, new Date());
	const res = await fetch(url.href, {
		method,
		headers,
		body,
		redirect: "manual",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (res.ok) {
		await res.body?.cancel();
		return;
	}
	throw await s3Failure(res);
}

// Code and Message out of S3's XML error body, read with a pattern: no XML parser for two elements.
async function s3Failure(res: Response): Promise<S3Error> {
	const text = (await res.text().catch(() => "")).slice(0, 4000);
	const code = element(text, "Code");
	if (!code) return new S3Error(`HTTP ${res.status}`, "", res.status);
	return new S3Error(code, element(text, "Message") ?? "", res.status);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function element(xml: string, name: string): string | null {
	const found = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
	if (found === undefined) return null;
	// A store's text, shown in Settings: entities read back, control characters dropped, kept short.
	return found
		.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e])
		.replace(/\p{Cc}/gu, "")
		.trim()
		.slice(0, 300);
}

/** Writes `body` at `key`. Throws an S3Error with the store's Code and Message. */
export const s3Put = (t: S3Target, key: string, body: Uint8Array<ArrayBuffer>, type: string): Promise<void> =>
	call(t, "PUT", key, body, type);

/** Deletes `key` (a missing key is no error to S3). Throws an S3Error with the store's Code and Message. */
export const s3Delete = (t: S3Target, key: string): Promise<void> => call(t, "DELETE", key, null);

const FIXES: Record<string, string> = {
	AccessDenied:
		"The key can't write here: give it permission to put and delete objects in this bucket (under the prefix, at least), then test again.",
	NoSuchBucket:
		"There is no bucket by that name at this endpoint: check the bucket's name, and that the endpoint is the bucket's own (its region or account).",
	SignatureDoesNotMatch:
		"The secret doesn't match the key id, or the region is wrong: set EXPORT_S3_SECRET again (wrangler secret put EXPORT_S3_SECRET) and check the region (auto for R2 and GCS).",
	InvalidAccessKeyId:
		"The store doesn't know this key id: set EXPORT_S3_KEY_ID again (wrangler secret put EXPORT_S3_KEY_ID), with a key made for this store.",
};

/** What to do about an S3 error code, for the codes a wrong setting causes; null for the others. */
export const s3Fix = (code: string): string | null => (Object.hasOwn(FIXES, code) ? FIXES[code] : null);

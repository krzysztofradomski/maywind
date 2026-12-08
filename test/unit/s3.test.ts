// src/s3.ts: the AWS Signature Version 4 signer and the two calls the bucket export makes, put and delete, to any
// S3-compatible store (S3, R2's S3 API, GCS's XML API with HMAC keys, MinIO). The network is always faked.

import assert from "node:assert/strict";
import { mock, type TestContext, test } from "node:test";
import { S3Error, type S3Target, s3Delete, s3Fix, s3Put, signV4, utf8 } from "../../src/s3.ts";

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

// AWS's published example: "Signature Calculations for the Authorization Header: Transferring Payload in a Single
// Chunk", Example: GET Object (the S3 API Reference). Its credentials are AWS's documentation placeholders.
const AWS_EXAMPLE: S3Target = {
	endpoint: "https://s3.amazonaws.com",
	bucket: "examplebucket",
	region: "us-east-1",
	keyId: "AKIAIOSFODNN7EXAMPLE",
	secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

test("signV4 reproduces AWS's GET Object example", async () => {
	const headers = await signV4(
		{
			method: "GET",
			url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
			headers: { range: "bytes=0-9" },
			body: null,
		},
		AWS_EXAMPLE,
		new Date("2013-05-24T00:00:00Z"),
	);
	assert.equal(
		headers.authorization,
		"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request," +
			"SignedHeaders=host;range;x-amz-content-sha256;x-amz-date," +
			"Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
	);
	assert.equal(headers["x-amz-date"], "20130524T000000Z");
	assert.equal(headers["x-amz-content-sha256"], EMPTY_SHA256);
	assert.equal(headers.range, "bytes=0-9");
	assert.ok(!("host" in headers), "fetch sets Host itself");
});

type Sent = { url: string; method: string; headers: Record<string, string>; body: Uint8Array | null; redirect: string };

// Fakes fetch for one test: each call is recorded and answered by `reply`.
function bucket(t: TestContext, reply: (sent: Sent) => Response = () => new Response(null, { status: 200 })) {
	const sent: Sent[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const body = init?.body;
		const s: Sent = {
			url: input instanceof Request ? input.url : input.toString(),
			method: init?.method ?? "GET",
			headers: Object.fromEntries(new Headers(init?.headers).entries()),
			body: body instanceof Uint8Array ? body : null,
			redirect: init?.redirect ?? "follow",
		};
		sent.push(s);
		return reply(s);
	});
	t.after(() => fake.mock.restore());
	return sent;
}

const TARGET: S3Target = {
	endpoint: "https://s3.eu-west-1.amazonaws.com",
	bucket: "studio-exports",
	region: "eu-west-1",
	keyId: "AKIDEXAMPLEKEYID0000",
	secret: "not-a-real-secret-but-long-enough-0000000",
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
	Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");

test("s3Put sends a path-style PUT whose signature covers the payload's hash", async (t) => {
	const sent = bucket(t);
	const body = utf8('{"rid":1}\n');
	await s3Put(TARGET, "maywind/G1/events/2026/12/07-0001.ndjson.gz", body, "application/gzip");
	assert.equal(sent.length, 1);
	const [put] = sent;
	assert.equal(put.method, "PUT");
	assert.equal(
		put.url,
		"https://s3.eu-west-1.amazonaws.com/studio-exports/maywind/G1/events/2026/12/07-0001.ndjson.gz",
	);
	assert.equal(put.headers["content-type"], "application/gzip");
	assert.equal(
		put.headers["x-amz-content-sha256"],
		await sha256(body),
		"the payload is signed, never UNSIGNED-PAYLOAD",
	);
	assert.match(
		put.headers.authorization,
		/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLEKEYID0000\/\d{8}\/eu-west-1\/s3\/aws4_request,SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date,Signature=[0-9a-f]{64}$/,
	);
	assert.deepEqual(put.body, body);
	assert.equal(put.redirect, "manual", "a redirect is not followed");
	assert.ok(!JSON.stringify(sent).includes(TARGET.secret), "the secret never leaves the Worker");
});

test("s3Delete sends a signed DELETE for the key", async (t) => {
	const sent = bucket(t, () => new Response(null, { status: 204 }));
	await s3Delete(TARGET, "maywind/.maywind-test");
	assert.equal(sent[0].method, "DELETE");
	assert.equal(sent[0].url, "https://s3.eu-west-1.amazonaws.com/studio-exports/maywind/.maywind-test");
	assert.equal(sent[0].headers["x-amz-content-sha256"], EMPTY_SHA256);
});

const xmlError = (code: string, message: string, status: number) =>
	new Response(
		`<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message><RequestId>R1</RequestId></Error>`,
		{ status, headers: { "content-type": "application/xml" } },
	);

test("an S3 error body's Code and Message become the thrown error, with a fix for the known codes", async (t) => {
	let reply = xmlError("AccessDenied", "Access Denied", 403);
	bucket(t, () => reply);
	const thrown = await s3Put(TARGET, "k", new Uint8Array(1), "application/gzip").then(
		() => null,
		(e: unknown) => e,
	);
	assert.ok(thrown instanceof S3Error);
	assert.equal(thrown.code, "AccessDenied");
	assert.equal(thrown.status, 403);
	assert.equal(thrown.message, "AccessDenied: Access Denied");
	for (const code of ["AccessDenied", "NoSuchBucket", "SignatureDoesNotMatch", "InvalidAccessKeyId"])
		assert.ok(s3Fix(code), code);
	assert.equal(s3Fix("SlowDown"), null);
	// The code is the bucket's text: one that names a property every object has is no code of ours.
	for (const code of ["constructor", "toString", "__proto__", "hasOwnProperty"]) assert.equal(s3Fix(code), null, code);
	// Entities are read back and control characters dropped.
	reply = xmlError("NoSuchBucket", "The specified bucket &amp; key\u0007 do not exist", 404);
	await assert.rejects(s3Delete(TARGET, "k"), { message: "NoSuchBucket: The specified bucket & key do not exist" });
	// A redirect (S3's PermanentRedirect for the wrong region) is an error, not followed.
	reply = xmlError("PermanentRedirect", "Use the bucket's own endpoint.", 301);
	await assert.rejects(s3Put(TARGET, "k", new Uint8Array(1), "application/gzip"), { code: "PermanentRedirect" });
	// A reply that isn't S3's XML says its status.
	reply = new Response("<html>bad gateway</html>", { status: 502 });
	await assert.rejects(s3Put(TARGET, "k", new Uint8Array(1), "application/gzip"), { message: "HTTP 502" });
});

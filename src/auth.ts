export { type Action, can, type Principal, type Role, seesGame } from "./roles.ts";

const enc = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const validSalt = (salt: string) => /^[0-9a-f]{32}$/i.test(salt);

export async function hashPassword(pw: string, salt?: string): Promise<{ hash: string; salt: string }> {
	salt ??= hex(crypto.getRandomValues(new Uint8Array(16)));
	if (!validSalt(salt)) throw new Error("Password salt must be 16 bytes encoded as hex");
	const bytes = Uint8Array.from(salt.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
	const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: bytes, iterations: 100_000 },
		key,
		256,
	);
	return { hash: hex(new Uint8Array(bits)), salt };
}

export async function checkPassword(pw: string, hash: string, salt: string): Promise<boolean> {
	if (!validSalt(salt) || !/^[0-9a-f]{64}$/i.test(hash)) return false;
	const derived = (await hashPassword(pw, salt)).hash;
	const expected = hash.toLowerCase();
	// Compare every character of the fixed-length hashes, without stopping at the first mismatch.
	let diff = 0;
	for (let i = 0; i < derived.length; i++) diff |= derived.charCodeAt(i) ^ expected.charCodeAt(i);
	return diff === 0;
}

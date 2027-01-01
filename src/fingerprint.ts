import { hex } from "./bytes.ts";

// Qualified symbols use the type for identity and the trait only for runtime detection.
function rustIdentity(symbol: string, runtime = false): string {
	if (symbol === "<unknown>" || symbol === "unknown") return "";
	if (symbol.startsWith("<")) {
		let depth = 1;
		let end = 1;
		let trait = -1;
		let typeEnd = -1;
		for (; end < symbol.length; end++) {
			if (depth === 1 && symbol.startsWith(" as ", end)) {
				trait = end + 4;
				typeEnd = end;
			}
			if (symbol[end] === "<") depth++;
			if (symbol[end] === ">" && --depth === 0) break;
		}
		symbol =
			symbol.slice(runtime && trait >= 0 ? trait : 1, !runtime && typeEnd >= 0 ? typeEnd : end) + symbol.slice(end + 1);
	}
	let depth = 0;
	let plain = "";
	for (const c of symbol) {
		if (c === "<") depth++;
		else if (c === ">") depth = Math.max(0, depth - 1);
		else if (!depth) plain += c;
	}
	return plain
		.replace(/::h[0-9a-f]{16}$/, "")
		.replace(/:{3,}/g, "::")
		.replace(/::$/, "")
		.replace(/\{closure#\d+\}/g, "{closure}");
}

// The hash Vite (Rollup, esbuild) puts before the extension, index-Ks-ZzjNn.js: 8 characters of base64url. A name of
// 8 lower-case letters is taken for a word; a random hash has no capital or digit about once in a thousand.
const VITE_HASH = /-(?=[\w-]{0,7}[A-Z\d])[\w-]{8}(?=\.\w+$)/;

// JS and Apple frames retain their symbol and file base name. Rust uses only the symbol,
// so stripped release builds and debug builds share the same identity.
function identity(symbol: string, location: string): string {
	const file =
		location
			.replace(/:\d+(?::\d+)?$/, "")
			.split(/[?#]/, 1)[0]
			.split(/[\\/]/)
			.at(-1) ?? "";
	if (
		/^(?:<unknown>|unknown)$/.test(symbol) ||
		/^maywind\.(?:js|ts)$/i.test(file) ||
		/^(?:Maywind(?:$|[.:])|maywind::)/.test(symbol) ||
		/^(?:std::|core::|alloc::|rust_begin_unwind|__rust)/.test(symbol) ||
		/^(?:CoreFoundation|libobjc|Foundation|libdyld)(?:\.|$)/.test(file) ||
		file === "Maywind" ||
		file.startsWith("libsystem_")
	)
		return "";
	return `${symbol}@${file.replace(VITE_HASH, "-#").replace(/[a-f0-9]{6,}|\d+/gi, "#")}`;
}

function firstFrame(detail: string | null): string {
	let rustLocation = false;
	// Bound work before any pattern test: even hostile detail cannot grow a regex's input beyond 300 characters.
	for (const raw of detail?.split("\n", 50) ?? []) {
		const line = raw.slice(0, 300).trim();
		const rust = /^\d+:\s+(.+)$/.exec(line);
		if (rust) {
			rustLocation = true;
			const symbol = rustIdentity(rust[1]);
			if (symbol && identity(rustIdentity(rust[1], true), "")) return symbol;
			continue;
		}
		if (rustLocation && line.startsWith("at ")) {
			rustLocation = false;
			continue;
		}
		rustLocation = false;
		// "3  Game  0x100abc  Symbol + 42", matched from both ends. As one pattern, its runs of spaces around the symbol
		// take cubic time on a line with many spaces and no "+": 14 ms for 300 characters.
		const apple = /^\d+\s+(\S+)\s+0x[\da-f]+\s+/i.exec(line);
		const end = line.search(/\s\+\s+\d+$/);
		if (apple && end > apple[0].length) {
			const frame = identity(line.slice(apple[0].length, end).trimEnd(), apple[1]);
			if (frame) return frame;
			continue;
		}
		if (line.startsWith("at ")) {
			const body = line.slice(3).trim();
			const paren = body.indexOf(" (");
			const symbol = paren < 0 ? "" : body.slice(0, paren);
			const location = paren < 0 ? body : body.slice(paren + 2, body.endsWith(")") ? -1 : undefined);
			if (!/:\d+(?::\d+)?$/.test(location) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(location)) continue;
			const frame = identity(symbol, location);
			if (frame) return frame;
		} else if (/@[^@\s]*:\d+(?::\d+)?\s*$/.test(line) || /@[a-z][a-z0-9+.-]*:\/\/[^@\s]+$/i.test(line)) {
			const at = line.lastIndexOf("@");
			const frame = identity(line.slice(0, at), line.slice(at + 1));
			if (frame) return frame;
		}
	}
	return "";
}

// Group errors by their stable message and first game frame, without retaining volatile ids or locations.
export async function fingerprint(message: string, detail: string | null): Promise<string> {
	const stable = message.replace(
		/https?:\/\/[^\s'"`<>]+|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:0x)?[a-f0-9]{6,}\b|\d+(?:\.\d+)?/gi,
		"#",
	);
	return digest(`${stable}\n${firstFrame(detail)}`);
}

async function digest(text: string): Promise<string> {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return hex(hash.slice(0, 8));
}

/** What an error group's id looks like: a fingerprint, or "n_" and 16 hex digits for errors sent before fingerprints. */
export const ERROR_ID = /^(?:n_)?[0-9a-f]{16}$/;

/** The id of the group of errors that have no fingerprint and one message: "n_" and the message's hash. */
export async function legacyErrorId(message: string): Promise<string> {
	return `n_${await digest(message)}`;
}

// A frame's identity retains its symbol and file base name, never its directory or volatile location.
function identity(symbol: string, location: string): string {
	const file =
		location
			.replace(/:\d+(?::\d+)?$/, "")
			.split(/[?#]/, 1)[0]
			.split(/[\\/]/)
			.at(-1) ?? "";
	if (
		/^maywind\.(?:js|ts)$/i.test(file) ||
		/^(?:Maywind(?:$|[.:])|maywind::)/.test(symbol) ||
		/^(?:std::|core::|alloc::|rust_begin_unwind|__rust)/.test(symbol) ||
		/^(?:CoreFoundation|libobjc|Foundation|libdyld)(?:\.|$)/.test(file) ||
		file === "Maywind" ||
		file.startsWith("libsystem_")
	)
		return "";
	return `${symbol}@${file.replace(/[a-f0-9]{6,}|\d+/gi, "#")}`;
}

function firstFrame(detail: string | null): string {
	let rustSymbol = "";
	// Bound work before any pattern test: even hostile detail cannot grow a regex's input beyond 300 characters.
	for (const raw of detail?.split("\n", 50) ?? []) {
		const line = raw.slice(0, 300).trim();
		const rust = /^\d+:\s+(.+)$/.exec(line);
		if (rust) {
			rustSymbol = rust[1];
			continue;
		}
		const apple = /^\d+\s+(\S+)\s+0x[\da-f]+\s+(.+?)\s+\+\s+\d+$/i.exec(line);
		if (apple) {
			const frame = identity(apple[2], apple[1]);
			if (frame) return frame;
			continue;
		}
		if (line.startsWith("at ")) {
			const body = line.slice(3).trim();
			const paren = body.indexOf(" (");
			const symbol = rustSymbol || (paren < 0 ? "" : body.slice(0, paren));
			const location = paren < 0 ? body : body.slice(paren + 2, body.endsWith(")") ? -1 : undefined);
			rustSymbol = "";
			if (!/:\d+(?::\d+)?$/.test(location) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(location)) continue;
			const frame = identity(symbol, location);
			if (frame) return frame;
		} else if (/@[^@\s]*:\d+(?::\d+)?\s*$/.test(line) || /@[a-z][a-z0-9+.-]*:\/\/[^@\s]+$/i.test(line)) {
			const at = line.lastIndexOf("@");
			const frame = identity(line.slice(0, at), line.slice(at + 1));
			if (frame) return frame;
		} else {
			rustSymbol = "";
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
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${stable}\n${firstFrame(detail)}`));
	return Array.from(new Uint8Array(hash).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Group errors by their stable message and first game frame, without retaining volatile ids or locations.
export async function fingerprint(message: string, detail: string | null): Promise<string> {
	const stable = message.replace(
		/https?:\/\/[^\s'"`<>]+|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:0x)?[a-f0-9]{6,}\b|\d+(?:\.\d+)?/gi,
		"#",
	);
	// V8 uses "at function (file:line:col)"; Firefox and Safari use "function@file:line:col".
	const frame =
		detail
			?.split("\n")
			.find((line) => !/maywind/i.test(line) && (/^\s*at\s+/.test(line) || /@.+:\d+(?::\d+)?\s*$/.test(line)))
			?.trim()
			.replace(/:\d+(?::\d+)?(?=\)?\s*$)/, "") ?? "";
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${stable}\n${frame}`));
	return Array.from(new Uint8Array(hash).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

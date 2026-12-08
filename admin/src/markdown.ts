// The agent's answers are text a model wrote from game data, so they are never HTML. This reads the small part of
// Markdown they use (paragraphs, **bold**, lists, `code`, links to the admin itself) into plain data, which agent.tsx
// draws as Preact nodes. Anything else, tags included, stays text.

export type Inline =
	| { t: "text"; s: string }
	| { t: "code"; s: string }
	| { t: "b"; c: Inline[] }
	| { t: "a"; href: string; c: Inline[] };
export type Block = { t: "p"; c: Inline[] } | { t: "ul" | "ol"; items: Inline[][] };

/** Where a link may go: a `#/` page of the admin, or an address on the admin's own origin. Anything else is null. */
function safeHref(href: string, origin: string): string | null {
	if (href.startsWith("#/")) return href;
	try {
		const u = new URL(href, origin);
		return (u.protocol === "http:" || u.protocol === "https:") && u.origin === origin ? u.href : null;
	} catch {
		return null;
	}
}

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

function inline(s: string, origin: string, bold = false): Inline[] {
	const out: Inline[] = [];
	let at = 0;
	const text = (to: number) => {
		if (to > at) out.push({ t: "text", s: s.slice(at, to) });
	};
	for (const m of s.matchAll(INLINE)) {
		text(m.index);
		at = m.index + m[0].length;
		if (m[1] !== undefined) out.push({ t: "code", s: m[1] });
		else if (m[2] !== undefined) out.push(bold ? { t: "text", s: m[2] } : { t: "b", c: inline(m[2], origin, true) });
		else {
			const href = safeHref(m[4], origin);
			const label = inline(m[3], origin, true);
			if (href) out.push({ t: "a", href, c: label });
			else out.push(...label);
		}
	}
	text(s.length);
	return out;
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

export function parseMarkdown(src: string, origin: string): Block[] {
	const blocks: Block[] = [];
	let para: string[] = [];
	const flush = () => {
		if (para.length) blocks.push({ t: "p", c: inline(para.join(" "), origin) });
		para = [];
	};
	for (const line of src.replace(/\r/g, "").split("\n")) {
		const item = BULLET.exec(line) ?? NUMBERED.exec(line);
		if (item) {
			flush();
			const kind = BULLET.test(line) ? "ul" : "ol";
			const last = blocks.at(-1);
			if (last && last.t === kind) last.items.push(inline(item[1], origin));
			else blocks.push({ t: kind, items: [inline(item[1], origin)] });
		} else if (!line.trim()) {
			flush();
			// A blank line ends a list, so the next item starts a new one.
			if (blocks.at(-1)?.t !== "p") blocks.push({ t: "p", c: [] });
		} else para.push(line.trim());
	}
	flush();
	return blocks.filter((b) => b.t !== "p" || b.c.length);
}

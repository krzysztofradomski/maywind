// The agent's answers are text a model wrote from game data, so they are never HTML. This reads the small part of
// Markdown they use (paragraphs, **bold**, lists, `code`, links to this game's pages in the admin) into plain data,
// which agent.tsx draws as Preact nodes. Anything else, tags included, stays text.

export type Inline =
	| { t: "text"; s: string }
	| { t: "code"; s: string }
	| { t: "b"; c: Inline[] }
	| { t: "a"; href: string; c: Inline[] };
export type Block = { t: "p"; c: Inline[] } | { t: "ul" | "ol"; items: Inline[][] };

/** Where a link may go: a page of this game in the admin, #/g/<game>/…. Anything else, other games' pages and the
 *  admin's other pages included, is null: the answer is a model's, and it may have read text a game sent. */
function safeHref(href: string, game: string): string | null {
	return href.startsWith(`#/g/${game}/`) ? href : null;
}

// Code, bold, a [label](link), or a bare admin address (#/g/<game>/<page>), which models often write instead of a link.
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|(#\/g\/[\w-]+(?:\/[\w-]+)*)/g;

function inline(s: string, game: string, bold = false): Inline[] {
	const out: Inline[] = [];
	let at = 0;
	const text = (to: number) => {
		if (to > at) out.push({ t: "text", s: s.slice(at, to) });
	};
	for (const m of s.matchAll(INLINE)) {
		text(m.index);
		at = m.index + m[0].length;
		if (m[1] !== undefined) out.push({ t: "code", s: m[1] });
		else if (m[2] !== undefined) out.push(bold ? { t: "text", s: m[2] } : { t: "b", c: inline(m[2], game, true) });
		else if (m[5] !== undefined) {
			const href = safeHref(m[5], game);
			out.push(href ? { t: "a", href, c: [{ t: "text", s: m[5] }] } : { t: "text", s: m[5] });
		} else {
			const href = safeHref(m[4], game);
			const label = inline(m[3], game, true);
			if (href) out.push({ t: "a", href, c: label });
			else out.push(...label);
		}
	}
	text(s.length);
	return out;
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

export function parseMarkdown(src: string, game: string): Block[] {
	const blocks: Block[] = [];
	let para: string[] = [];
	const flush = () => {
		if (para.length) blocks.push({ t: "p", c: inline(para.join(" "), game) });
		para = [];
	};
	for (const line of src.replace(/\r/g, "").split("\n")) {
		const item = BULLET.exec(line) ?? NUMBERED.exec(line);
		if (item) {
			flush();
			const kind = BULLET.test(line) ? "ul" : "ol";
			const last = blocks.at(-1);
			if (last && last.t === kind) last.items.push(inline(item[1], game));
			else blocks.push({ t: kind, items: [inline(item[1], game)] });
		} else if (!line.trim()) {
			flush();
			// A blank line ends a list, so the next item starts a new one.
			if (blocks.at(-1)?.t !== "p") blocks.push({ t: "p", c: [] });
		} else para.push(line.trim());
	}
	flush();
	return blocks.filter((b) => b.t !== "p" || b.c.length);
}

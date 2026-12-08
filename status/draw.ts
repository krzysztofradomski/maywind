// The status page's drawing: a StatusPage in, elements out. Everything from the reply goes in as text.

import {
	COMPONENT_LABELS,
	type StatusComponent,
	type StatusDay,
	type StatusNote,
	type StatusPage,
} from "../src/status-shape.ts";

const el = (doc: Document, tag: string, className?: string, text?: string): HTMLElement => {
	const node = doc.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};
// appendChild, since append is typed for the Worker's HTML rewriter in the tests' project (worker types and DOM meet).
const add = (parent: HTMLElement, ...children: HTMLElement[]) => {
	for (const child of children) parent.appendChild(child);
};
const byId = (doc: Document, id: string): HTMLElement => {
	const node = doc.getElementById(id);
	if (!node) throw new Error(`status page: no #${id}`);
	return node;
};

/** Share of due checks that passed over the days that had any, as "99.98%", or null when none were due. */
export function uptime(days: StatusDay[]): string | null {
	let up = 0;
	let checks = 0;
	for (const d of days) {
		up += d.up;
		checks += d.checks;
	}
	if (checks === 0) return null;
	// A failure never rounds up to 100.
	const share = up === checks ? 100 : Math.min((up / checks) * 100, 99.99);
	return `${share.toFixed(share >= 99 ? 2 : 1)}%`;
}

function barClass(d: StatusDay): string {
	if (d.checks === 0) return "bar";
	return d.up === d.checks ? "bar up" : d.up / d.checks >= 0.95 ? "bar part" : "bar down";
}

const STATE_WORDS = { up: "Operational", down: "Down", unknown: "Unknown" };

function drawComponent(doc: Document, c: StatusComponent): HTMLElement {
	const box = el(doc, "section", "component");
	const head = el(doc, "div", "head");
	const share = uptime(c.days);
	add(
		head,
		el(doc, "span", undefined, COMPONENT_LABELS[c.name]),
		el(doc, "span", `state ${c.now}`, `${STATE_WORDS[c.now]}${share ? ` · ${share} up` : ""}`),
	);
	const bars = el(doc, "div", "bars");
	for (const d of c.days) {
		const bar = el(doc, "div", barClass(d));
		bar.title = d.checks === 0 ? `${d.day}: no data` : `${d.day}: ${((d.up / d.checks) * 100).toFixed(2)}% up`;
		add(bars, bar);
	}
	const axis = el(doc, "div", "axis");
	add(axis, el(doc, "span", undefined, "90 days ago"), el(doc, "span", undefined, "Today"));
	add(box, head, bars, axis);
	return box;
}

const when = (ts: number) => new Date(ts).toLocaleString();

function drawNote(doc: Document, n: StatusNote): HTMLElement {
	const box = el(doc, "article", "note");
	add(
		box,
		el(doc, "h3", undefined, n.title),
		el(
			doc,
			"div",
			"when",
			n.resolved_at === null ? `Since ${when(n.ts)}` : `${when(n.ts)}, resolved ${when(n.resolved_at)}`,
		),
		el(doc, "p", undefined, n.body),
	);
	return box;
}

/** Draws the page into the document of status/index.html. */
export function draw(doc: Document, page: StatusPage): void {
	const summary = byId(doc, "summary");
	byId(doc, "components").replaceChildren(...page.components.map((c) => drawComponent(doc, c)));
	if (page.components.length === 0) {
		summary.className = "summary";
		summary.textContent = "No checks have run yet.";
	} else if (page.components.every((c) => c.now === "up")) {
		summary.className = "summary up";
		summary.textContent = "All systems operational.";
	} else {
		summary.className = "summary down";
		const down = page.components.filter((c) => c.now !== "up").map((c) => COMPONENT_LABELS[c.name]);
		summary.textContent = `Not operational: ${down.join(", ")}.`;
	}
	for (const [section, target, notes] of [
		["open-notes", "open-list", page.notes.filter((n) => n.resolved_at === null)],
		["resolved-notes", "resolved-list", page.notes.filter((n) => n.resolved_at !== null)],
	] as const) {
		byId(doc, section).hidden = notes.length === 0;
		byId(doc, target).replaceChildren(...notes.map((n) => drawNote(doc, n)));
	}
}

/** What the page says when /status.json can't be read. */
export function drawFailure(doc: Document): void {
	const summary = byId(doc, "summary");
	summary.className = "summary down";
	summary.textContent = "The status could not be loaded. Try again in a minute.";
}

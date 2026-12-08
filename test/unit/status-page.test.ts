// The public status page (status/): it loads nothing from another origin and runs no inline script, and draws what
// /status.json says as text.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Window } from "happy-dom";
import type { StatusDay, StatusPage } from "../../src/status-shape.ts";
import { draw, drawFailure, uptime } from "../../status/draw.ts";

const html = readFileSync("status/index.html", "utf8");
// happy-dom's document stands in for the browser's, hence the cast through unknown.
const open = () => {
	const w = new Window({ url: "https://status.example/status/" });
	w.document.write(html);
	return { w, doc: w.document as unknown as Document };
};
const day = (up: number, checks: number): StatusDay => ({ day: "2030-01-01", up, checks });
const days = (n: number, of: StatusDay) => Array.from({ length: n }, () => of);

test("the page loads its one script from its own address and nothing from another origin", async () => {
	const { w, doc } = open();
	const scripts = [...doc.querySelectorAll("script")];
	assert.deepEqual(
		scripts.map((s) => [s.getAttribute("src"), s.textContent.trim()]),
		[["main.js", ""]],
		"one script, from a file, none inline",
	);
	assert.doesNotMatch(html, /(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i, "no address of another origin");
	assert.doesNotMatch(html, /@import|url\(|<link /i, "no stylesheet or font to fetch");
	assert.match(html, /prefers-color-scheme: dark/);
	await w.happyDOM.close();
});

test("the share of checks that passed is never rounded up to 100", () => {
	assert.equal(uptime([day(0, 0)]), null);
	assert.equal(uptime(days(90, day(288, 288))), "100.00%");
	assert.equal(uptime([day(287, 288)]), "99.65%");
	assert.equal(uptime([day(99999, 100000)]), "99.99%");
	assert.equal(uptime([day(1, 2)]), "50.0%");
});

test("it draws a bar for each day, each component's state, and the notes open first, as text", async () => {
	const { w, doc } = open();
	const page: StatusPage = {
		components: [
			{ name: "intake", now: "up", days: [...days(88, day(288, 288)), day(280, 288), day(0, 288)] },
			{ name: "config", now: "down", days: days(90, day(0, 0)) },
		],
		notes: [
			{ id: 1, ts: 1_900_000_000_000, title: "Slow <b>intake</b>", body: "Events are late.", resolved_at: null },
			{ id: 2, ts: 1_800_000_000_000, title: "Old", body: "Fixed.", resolved_at: 1_800_003_600_000 },
		],
	};
	draw(doc, page);
	const bars = [...doc.querySelectorAll(".component:nth-child(1) .bar")].map((b) => b.className);
	assert.equal(bars.length, 90);
	assert.deepEqual([bars[0], bars[88], bars[89]], ["bar up", "bar part", "bar down"]);
	assert.equal(doc.querySelectorAll(".component:nth-child(2) .bar.up, .component:nth-child(2) .bar.down").length, 0);
	assert.match(doc.getElementById("summary")?.textContent ?? "", /^Not operational: Remote config\.$/);
	assert.match(doc.querySelector(".component .state")?.textContent ?? "", /^Operational · 98\.9% up$/);
	assert.match(doc.querySelectorAll(".component .state")[1]?.textContent ?? "", /^Down$/);
	const open_ = doc.getElementById("open-list");
	assert.equal(open_?.textContent?.includes("Slow <b>intake</b>"), true, "markup in a note is text");
	assert.equal(open_?.querySelector("b"), null);
	assert.equal(doc.getElementById("open-notes")?.hidden, false);
	assert.match(doc.getElementById("resolved-list")?.textContent ?? "", /Old[\s\S]*resolved/);
	// Nothing open: that section hides. Nothing checked: the page says so.
	draw(doc, { components: [], notes: [] });
	assert.equal(doc.getElementById("open-notes")?.hidden, true);
	assert.equal(doc.getElementById("resolved-notes")?.hidden, true);
	assert.equal(doc.getElementById("summary")?.textContent, "No checks have run yet.");
	draw(doc, { components: [{ name: "admin", now: "up", days: days(90, day(288, 288)) }], notes: [] });
	assert.equal(doc.getElementById("summary")?.textContent, "All systems operational.");
	drawFailure(doc);
	assert.match(doc.getElementById("summary")?.textContent ?? "", /could not be loaded/);
	await w.happyDOM.close();
});

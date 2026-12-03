// The wind field (admin/src/wind.ts): streaks that cross from left to right. A gust is one streak, a fall sinks and
// fades, a burst is a ring, ambient streaks come back for ever, and a breeze sends coloured streaks by itself.

import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Window } from "happy-dom";
import { wind } from "../../admin/src/wind.ts";

type Op = { op: string; args: unknown[] };

// A page with one 800 by 250 canvas, a drawing surface that records every call, a clock and dice that repeat from
// run to run, and frames that arrive only when the test asks for one. Each test file runs in its own process, so
// the globals set here are not put back.
function stage(t: TestContext, still = false) {
	const w = new Window({ url: "http://x/" });
	w.document.body.innerHTML = "<canvas></canvas>";
	const ops: Op[] = [];
	const ink: Record<string | symbol, unknown> = new Proxy<Record<string | symbol, unknown>>(
		{},
		{
			get:
				(_, k) =>
				(...args: unknown[]) => {
					ops.push({ op: String(k), args });
					return ink;
				},
			set: () => true,
		},
	);
	// Windows share their element classes, so a later stage has to be able to replace these two.
	Object.defineProperty(w.HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => ink });
	Object.defineProperty(w.HTMLCanvasElement.prototype, "getBoundingClientRect", {
		configurable: true,
		value: () => ({ left: 0, top: 0, width: 800, height: 250 }),
	});
	let clock = 1000,
		seed = 7;
	t.mock.method(Math, "random", () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	});
	const frames: FrameRequestCallback[] = [];
	const globals = {
		document: w.document,
		getComputedStyle: w.getComputedStyle.bind(w),
		MutationObserver: w.MutationObserver,
		devicePixelRatio: 1,
		performance: { now: () => clock },
		matchMedia: () => ({ matches: still }),
		ResizeObserver: class {
			observe() {}
			disconnect() {}
		},
		requestAnimationFrame: (f: FrameRequestCallback) => frames.push(f),
		cancelAnimationFrame: () => frames.splice(0),
	};
	for (const [k, value] of Object.entries(globals))
		Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
	const canvas = document.querySelector<HTMLCanvasElement>("canvas");
	assert.ok(canvas);
	// One frame, 50 ms after the last; returns what was drawn in it.
	const frame = () => {
		ops.length = 0;
		clock += 50;
		frames.shift()?.(clock);
		return [...ops];
	};
	return {
		canvas,
		ops,
		frames,
		frame,
		// The frame that many seconds from now.
		after(seconds: number) {
			let drawn: Op[] = [];
			for (let i = 0; i < seconds * 20; i++) drawn = frame();
			return drawn;
		},
		close: () => w.happyDOM.close(),
	};
}
const count = (ops: Op[], op: string) => ops.filter((o) => o.op === op).length;
// Where the head of the one streak in a frame is: the end of its line.
const head = (ops: Op[]) => {
	const [x, y] = ops.find((o) => o.op === "lineTo")?.args ?? [];
	assert.ok(typeof x === "number" && typeof y === "number", "a streak was drawn");
	return { x, y };
};

test("a gust is one streak that crosses the field from the left and is then forgotten", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 0);
	assert.equal(count(s.frame(), "stroke"), 0, "an empty field draws nothing");
	field.gust({ y: 0.5, color: "red" });
	const first = s.frame(),
		later = s.after(2);
	assert.equal(count(first, "stroke"), 1);
	assert.deepEqual(first.find((o) => o.op === "addColorStop" && o.args[0] === 1)?.args, [1, "red"], "in its colour");
	assert.ok(head(first).x < 20, "it starts at the left edge");
	assert.ok(head(later).x > head(first).x + 150, "and moves right");
	assert.ok(Math.abs(head(later).y - 125) < 12, "in the lane it was given: half way down");
	assert.equal(count(s.after(10), "stroke"), 0, "ten seconds later it has left");
	field.stop();
	await s.close();
});

test("a gust can climb to another lane, and a fall sinks and fades out before it gets across", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 0);
	field.gust({ y: 0.8, to: 0.2, color: "blue" });
	const low = head(s.frame()).y;
	const high = head(s.after(4)).y;
	assert.ok(low > 180 && high < low - 60, `it climbs: from ${low} to ${high}`);
	s.after(10);

	field.gust({ y: 0.3, color: "red", kind: "fall" });
	const start = head(s.frame()).y;
	const sunk = s.after(1.5);
	assert.equal(count(sunk, "stroke"), 1, "still visible early on");
	assert.ok(head(sunk).y > start, "and lower than it began");
	assert.equal(count(s.after(4), "stroke"), 0, "gone well before the right edge");
	field.stop();
	await s.close();
});

test("a burst is a ring around a dot that fades within a second", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 0);
	field.gust({ y: 0.5, color: "gold", kind: "burst" });
	const drawn = s.frame();
	assert.equal(count(drawn, "arc"), 2, "a ring and a dot");
	assert.equal(count(drawn, "lineTo"), 0, "and no streak");
	assert.equal(count(s.after(1), "arc"), 0);
	field.stop();
	await s.close();
});

test("ambient streaks never run out: each one that leaves comes back in", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 5);
	assert.equal(count(s.frame(), "stroke"), 5);
	assert.equal(count(s.after(60), "stroke"), 5, "a minute later there are still five");
	field.setAmbient(2);
	assert.equal(count(s.frame(), "stroke"), 2);
	field.setAmbient(4);
	assert.equal(count(s.frame(), "stroke"), 4);
	field.stop();
	await s.close();
});

test("a breeze sends streaks by itself, at about the rate asked for, and no field has one unasked", async (t) => {
	const s = stage(t);
	const calm = wind(s.canvas, 0);
	assert.equal(count(s.after(5), "stroke"), 0, "no breeze, no streaks");
	calm.stop();

	const field = wind(s.canvas, 0, 2);
	// Two a second, each five to eight seconds on stage: ten to sixteen at a time once the field has filled. A
	// few of them are falls, which fade early, or bursts, which are not streaks.
	const filling = count(s.after(2), "stroke");
	assert.ok(filling >= 2 && filling <= 6, `${filling} streaks after two seconds`);
	for (const seconds of [10, 30]) {
		const n = count(s.after(seconds), "stroke");
		assert.ok(n >= 7 && n <= 17, `${n} streaks ${seconds} seconds on`);
	}
	field.stop();
	await s.close();
});

test("with reduced motion the field stays empty and asks for no frames", async (t) => {
	const s = stage(t, true);
	const field = wind(s.canvas, 5, 2);
	field.gust({ y: 0.5, color: "red" });
	assert.equal(s.frames.length, 0, "no frame was asked for");
	assert.equal(count(s.ops, "stroke") + count(s.ops, "arc"), 0, "nothing is drawn");
	field.stop();
	await s.close();
});

test("stopping the field cancels the next frame, and a frame that arrives anyway draws nothing", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 3);
	assert.equal(count(s.frame(), "stroke"), 3);
	const next = s.frames[0];
	assert.ok(next, "a next frame is waiting");
	field.stop();
	assert.equal(s.frames.length, 0);
	s.ops.length = 0;
	next(5000);
	assert.equal(s.ops.length, 0);
	await s.close();
});

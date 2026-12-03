// The wind field (admin/src/wind.ts): the ribbons the overview's hero flies. They are drawn as filled shapes,
// move every frame, bend away from the pointer, come back after leaving, and hold still when motion is reduced.

import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Window } from "happy-dom";
import { wind } from "../../admin/src/wind.ts";

type Op = { op: string; args: unknown[] };

// A page with one canvas in a box, a drawing surface that records every call, a clock and dice that repeat from
// run to run, and frames that arrive only when the test asks for one. Each test file runs in its own process, so
// the globals set here are not put back.
function stage(t: TestContext, still = false) {
	const w = new Window({ url: "http://x/" });
	w.document.body.innerHTML = '<div id="box"><canvas></canvas></div>';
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
	let clock = 1000,
		seed = 7,
		measured = 0;
	Object.defineProperty(w.HTMLCanvasElement.prototype, "getBoundingClientRect", {
		configurable: true,
		value: () => {
			measured++;
			return { left: 0, top: 0, width: 800, height: 250 };
		},
	});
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
	return {
		canvas,
		ops,
		frames,
		// How often the canvas was asked where it is: the field asks when the pointer moves over it.
		measured: () => measured,
		// One frame, 50 ms after the last; returns what was drawn in it.
		frame() {
			ops.length = 0;
			clock += 50;
			frames.shift()?.(clock);
			return [...ops];
		},
		point: (x: number, y: number) =>
			w.document.getElementById("box")?.dispatchEvent(new w.MouseEvent("pointermove", { clientX: x, clientY: y })),
		leave: () => w.document.getElementById("box")?.dispatchEvent(new w.MouseEvent("pointerleave")),
		close: () => w.happyDOM.close(),
	};
}
const count = (ops: Op[], op: string) => ops.filter((o) => o.op === op).length;
const path = (ops: Op[]) => ops.filter((o) => o.op === "lineTo").flatMap((o) => o.args as number[]);

test("without ribbons the field draws no shapes; with them, one filled shape per ribbon in every frame", async (t) => {
	const s = stage(t);
	const plain = wind(s.canvas, 0);
	assert.equal(count(s.frame(), "closePath"), 0);
	plain.stop();

	const field = wind(s.canvas, 0, 6);
	const first = s.frame(),
		second = s.frame();
	assert.equal(count(first, "closePath"), 6, "six ribbons, six shapes");
	assert.ok(count(first, "fill") >= 6, "and they are filled");
	assert.ok(path(first).length > 6 * 2 * 8, "each one is a trail of many points, there from the first frame");
	assert.ok(path(first).every(Number.isFinite), "every point is a real position");
	assert.notDeepEqual(path(first), path(second), "they move");
	field.stop();
	await s.close();
});

test("a ribbon that blows off the right edge comes back in from the left", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 0, 4);
	// A minute of wind: every ribbon has crossed the 800 px field several times.
	// One that has just come back is too short to draw for a few frames, so count over the last five seconds.
	let drawn: Op[] = [],
		most = 0;
	for (let i = 0; i < 1200; i++) {
		drawn = s.frame();
		if (i >= 1100) most = Math.max(most, count(drawn, "closePath"));
	}
	assert.equal(most, 4, "all four are still flying");
	const xs = path(drawn).filter((_, i) => i % 2 === 0);
	assert.ok(
		xs.some((x) => x > 0 && x < 800),
		"something is still on stage",
	);
	assert.ok(
		xs.every((x) => x > -400 && x < 1300),
		"and nothing has flown away for good",
	);
	field.stop();
	await s.close();
});

test("ribbons bend away from the pointer, and only while it is over the field", async (t) => {
	const run = async (act: (s: ReturnType<typeof stage>) => void) => {
		const s = stage(t);
		const field = wind(s.canvas, 0, 8);
		act(s);
		let drawn: Op[] = [];
		for (let i = 0; i < 40; i++) drawn = s.frame();
		field.stop();
		await s.close();
		return path(drawn);
	};
	const calm = await run(() => {});
	assert.deepEqual(await run(() => {}), calm, "the same wind blows the same way twice");
	assert.notDeepEqual(await run((s) => s.point(400, 125)), calm, "a pointer in the middle pushes ribbons off course");
	assert.deepEqual(
		await run((s) => {
			s.point(400, 125);
			s.leave();
		}),
		calm,
		"and once it has left, they fly as before",
	);
});

test("with reduced motion the ribbons are a still picture: drawn once, never animated, deaf to the pointer", async (t) => {
	const s = stage(t, true);
	const field = wind(s.canvas, 0, 6);
	assert.equal(count(s.ops, "closePath"), 6, "the picture is there");
	assert.equal(s.frames.length, 0, "no frame was asked for");
	const before = [s.ops.length, s.measured()];
	s.point(400, 125);
	field.gust({ y: 0.5, color: "red" });
	assert.deepEqual([s.ops.length, s.measured()], before, "nothing redraws and the pointer is not followed");
	field.stop();
	await s.close();
});

test("stopping the field ends the drawing and stops listening to the pointer", async (t) => {
	const s = stage(t);
	const field = wind(s.canvas, 0, 6);
	assert.equal(count(s.frame(), "closePath"), 6);
	const next = s.frames[0];
	assert.ok(next, "a next frame is waiting");
	s.point(400, 125);
	const measured = s.measured();
	field.stop();
	assert.equal(s.frames.length, 0, "the waiting frame is cancelled");
	s.ops.length = 0;
	next(5000);
	assert.equal(s.ops.length, 0, "and draws nothing if it arrives anyway");
	s.point(300, 100);
	assert.equal(s.measured(), measured, "the pointer is no longer followed");
	await s.close();
});

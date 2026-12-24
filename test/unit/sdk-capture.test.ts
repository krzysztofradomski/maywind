// Automatic capture through the built SDK, with no Worker or listening sockets.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Options } from "../../sdk/maywind.ts";
import type { WireEvent } from "../../sdk/wire.ts";

const original = {
	fetch: globalThis.fetch,
	setInterval: globalThis.setInterval,
	window: Object.getOwnPropertyDescriptor(globalThis, "window"),
	document: Object.getOwnPropertyDescriptor(globalThis, "document"),
	localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
	addEventListener: Object.getOwnPropertyDescriptor(globalThis, "addEventListener"),
};
let moduleId = 0;
afterEach(() => {
	Object.assign(globalThis, { fetch: original.fetch, setInterval: original.setInterval });
	for (const key of ["window", "document", "localStorage", "addEventListener"] as const) {
		const descriptor = original[key];
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else Reflect.deleteProperty(globalThis, key);
	}
});

async function start(options: Partial<Options> = {}, browser = true) {
	const stored = new Map<string, string>();
	const callbacks: Record<
		string,
		(event: { message?: string; error?: unknown; reason?: unknown; preventDefault(): never }) => void
	> = {};
	const listen = (type: string, callback: (typeof callbacks)[string]) => {
		callbacks[type] = callback;
	};
	Object.assign(globalThis, {
		localStorage: {
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: (key: string, value: string) => stored.set(key, value),
			removeItem: (key: string) => stored.delete(key),
		},
		fetch: async () => {
			throw new Error("offline");
		},
		setInterval: () => 0,
		addEventListener: listen,
		document: { addEventListener: listen },
	});
	if (browser) Object.assign(globalThis, { window: { addEventListener: listen } });
	else Reflect.deleteProperty(globalThis, "window");
	const sdk: typeof import("../../sdk/maywind.ts") = await import(`../../public/sdk/maywind.js?capture=${moduleId++}`);
	sdk.init({ key: "pk_a", version: "1", endpoint: "https://mw.test", performance: false, ...options });
	await sdk.ready;
	await sdk.flush();
	const events = () =>
		(JSON.parse(stored.get("mw_q:pk_a") ?? "[]") as WireEvent[]).filter((event) => event.type === "error");
	const emit = (type: string, event: { message?: string; error?: unknown; reason?: unknown }) =>
		callbacks[type]({
			...event,
			preventDefault() {
				assert.fail("never preventDefault");
			},
		});
	return { sdk, callbacks, events, emit };
}

test("sdk: uncaught errors carry cleaned stacks and share a rolling 10-per-minute cap", async (t) => {
	t.mock.method(Date, "now", () => 100_000);
	const page = await start();
	for (let i = 0; i < 15; i++)
		page.emit("error", { message: `boom ${i}`, error: { stack: "Error\r\n\tat spawn (game.js:1:2)\u0000" } });
	page.emit("unhandledrejection", { reason: new Error("also capped") });
	assert.equal(page.events().length, 10);
	assert.deepEqual(page.events()[0], {
		type: "error",
		name: "boom 0",
		status: "error",
		detail: "Error\n\tat spawn (game.js:1:2) ",
		ts: 100_000,
		...Object.fromEntries(Object.entries(page.events()[0]).filter(([k]) => k === "s" || k === "v" || k === "n")),
	});
	t.mock.method(Date, "now", () => 159_999);
	page.emit("error", { message: "still capped" });
	assert.equal(page.events().length, 10);
	t.mock.method(Date, "now", () => 160_000);
	page.emit("unhandledrejection", { reason: { message: "rejected", stack: "at task (game.js:1:2)" } });
	page.emit("unhandledrejection", { reason: "plain rejection" });
	page.emit("unhandledrejection", { reason: null });
	assert.deepEqual(
		page
			.events()
			.slice(10)
			.map(({ name, detail }) => [name, detail]),
		[
			["rejected", "at task (game.js:1:2)"],
			["plain rejection", undefined],
			["null", undefined],
		],
	);
});

test("sdk: errors false and non-browser init add no error listeners", async () => {
	for (const page of [await start({ errors: false }), await start({}, false)]) {
		assert.equal(page.callbacks.error, undefined);
		assert.equal(page.callbacks.unhandledrejection, undefined);
	}
});

test("sdk: reporting failures and recursive errors never escape or loop", async () => {
	const page = await start();
	let reads = 0;
	const reason = {
		get message() {
			reads++;
			page.emit("error", { message: "recursive" });
			throw new Error("broken getter");
		},
	};
	assert.doesNotThrow(() => page.emit("unhandledrejection", { reason }));
	assert.equal(reads, 1);
	assert.equal(page.events().length, 0);
	page.emit("error", { message: "healthy" });
	assert.equal(page.events().length, 1);
	page.sdk.optOut();
	page.emit("error", { message: "opted out" });
	assert.equal(page.events().length, 0);
});

test("sdk: manual errors preserve fields and severity and clean/cap optional detail", async () => {
	const page = await start();
	page.sdk.error("old caller", "warning", { stage: 2 });
	page.sdk.error("stack", undefined, undefined, ` a\r\nb\rc\u2028d\u2029\t\n\u0000\u0085${"x".repeat(4100)}`);
	assert.deepEqual(page.events()[0].fields, { stage: 2 });
	assert.equal(page.events()[0].status, "warning");
	assert.equal(page.events()[0].detail, undefined);
	assert.equal(page.events()[1].detail, ` a\nb\nc\nd\n\t\n  ${"x".repeat(4100)}`.slice(0, 4000));
	assert.equal(page.events()[1].status, "error");
});

test("sdk: empty detail is omitted and message/detail share privacy cleaning", async () => {
	const page = await start();
	page.sdk.error("https://game.test/a?secret=1#x /Users/alice/game.ts", "error", undefined, "");
	assert.equal(page.events()[0].name, "https://game.test/a ~/game.ts");
	assert.equal(Object.hasOwn(page.events()[0], "detail"), false);
	page.sdk.error("boom", "error", undefined, "file:///C:/Users/alice/game.ts?secret=1#x");
	assert.equal(page.events()[1].detail, "file://~/game.ts");
});

test("sdk: opaque cross-origin errors are ignored without consuming the capture budget", async () => {
	const page = await start();
	for (let i = 0; i < 20; i++) page.emit("error", { message: "Script error." });
	assert.equal(page.events().length, 0);
	page.emit("error", { message: "Script error.", error: { stack: "at spawn (game.js:1:2)" } });
	page.emit("error", { message: "Script error" });
	assert.equal(page.events().length, 2);
});

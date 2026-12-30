// End to end for the SDKs that aren't TypeScript: each one's smoke program, built with its own toolchain, lives a
// game's whole life against the Worker over HTTP (the Worker runs in Node on local D1 and KV, as in the unit tests),
// and what it sent is read back from the database. A port whose toolchain isn't installed is skipped, by name, unless
// MAYWIND_REQUIRE_NATIVE is "true", as in the pipeline when an SDK or the contract changed. "false", as in the pipeline
// when neither did, skips them all.

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { api, type Created, env, handle, useWorker } from "../worker.ts";

useWorker();

let server: Server,
	endpoint = "";
before(async () => {
	// The Worker behind a real port, so a native program can reach it.
	server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const reply = await handle(
			new Request(`http://x${req.url}`, {
				method: req.method,
				body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
			}),
			env,
		);
		res.writeHead(reply.status, Object.fromEntries(reply.headers));
		res.end(Buffer.from(await reply.arrayBuffer()));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server?.close());

const REQUIRE = process.env.MAYWIND_REQUIRE_NATIVE;
const run = promisify(execFile);
const installed = (tool: string) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0;
// The OS this test runs on, as the SDKs name it.
const OS: Record<string, string> = { darwin: "macos", linux: "linux", win32: "windows" };

// `quits`: the smoke program ends its session as a game that quits does (Swift hears that from the app, which a
// command-line program doesn't have).
type Port = {
	name: string;
	tool: string;
	command: string;
	args: string[];
	cwd: string;
	version: string;
	quits: boolean;
	tag: string; // its custom event is smoke:<tag>
};
const PORTS: Port[] = [
	{
		name: "Rust",
		tool: "cargo",
		command: "cargo",
		args: ["run", "--quiet", "--example", "smoke"],
		cwd: "sdk/rust",
		version: "2.0.0-rust",
		quits: true,
		tag: "rust",
	},
	{
		name: "Swift",
		tool: "swift",
		command: "swift",
		args: ["run", "--quiet", "MaywindSmoke"],
		cwd: ".",
		version: "2.0.0-swift",
		quits: false,
		tag: "swift",
	},
	{
		name: "Godot",
		tool: "godot",
		command: "godot",
		args: ["--headless", "--path", "sdk/godot", "-s", "smoke/smoke.gd"],
		cwd: ".",
		version: "2.0.0-godot",
		quits: true,
		tag: "godot",
	},
	{
		name: "C++",
		tool: "cmake",
		command: "sh",
		// Configure and build quietly (errors still reach stderr), then run.
		args: [
			"-c",
			"cmake -S sdk/cpp -B sdk/cpp/build -DMAYWIND_TESTS=ON >/dev/null && " +
				"cmake --build sdk/cpp/build --target maywind_smoke >/dev/null 2>&1 && sdk/cpp/build/maywind_smoke",
		],
		cwd: ".",
		version: "2.0.0-cpp",
		quits: true,
		tag: "cpp",
	},
];

type Row = { type: string; name: string | null; platform: string; runtime: string; version: string };

for (const port of PORTS) {
	test(`the ${port.name} SDK's events reach the Worker, with where it ran`, {
		skip:
			REQUIRE === "false"
				? "no SDK changed"
				: !installed(port.tool) && REQUIRE !== "true" && `${port.tool} is not installed`,
		timeout: 15 * 60_000,
	}, async () => {
		const game = (await api<Created>("/games", { method: "POST", body: { name: `${port.name} smoke` } })).body;
		await api(`/games/${game.id}/config`, { method: "PUT", body: { values: { speed: 2 }, expected_version: 0 } });
		const variants = [
			{ name: "a", weight: 1, values: {} },
			{ name: "b", weight: 1, values: {} },
		];
		const exp = { id: "smoke_test", name: "Smoke", status: "running", goal: "smoke:done", variants };
		assert.equal((await api(`/games/${game.id}/experiments`, { method: "PUT", body: exp })).status, 200);

		const { stdout } = await run(port.command, port.args, {
			cwd: port.cwd,
			env: {
				...process.env,
				MAYWIND_KEY: game.key,
				MAYWIND_ENDPOINT: endpoint,
				MAYWIND_DIR: mkdtempSync(join(tmpdir(), `maywind-${port.tool}-`)),
			},
			timeout: 15 * 60_000,
		});
		const variant = /variant=(\w*)/.exec(stdout)?.[1];
		assert.ok(variant === "a" || variant === "b", `it was put in a variant: ${stdout}`);
		assert.match(stdout, /speed=2\b/, "it read the remote config");

		const { results } = await env.DB.prepare(
			"SELECT type, name, platform, runtime, version FROM events WHERE project_id = ? ORDER BY ts, rowid",
		)
			.bind(game.id)
			.all<Row>();
		assert.deepEqual(
			results.map((r) => [r.type, r.name]),
			[
				["session_start", null],
				["progress", "level-1"],
				["design", `smoke:${port.tag}`],
				["business", "coin_pack"],
				["resource", "coins"],
				["resource", "coins"],
				["ad", "level_end"],
				["error", "Smoke test error"],
				...(port.quits ? [["session_end", null]] : []),
			],
		);
		assert.ok(
			results.every(
				(r) => r.platform === (OS[process.platform] ?? "other") && r.runtime === "app" && r.version === port.version,
			),
			JSON.stringify(results[0]),
		);
		const assigned = await env.DB.prepare("SELECT variant FROM assignments WHERE project_id = ?")
			.bind(game.id)
			.first<{ variant: string }>();
		assert.equal(assigned?.variant, variant, "the variant it reported is the one it used");
	});
}

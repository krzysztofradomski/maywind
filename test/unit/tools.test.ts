// The tools the MCP server and the agent share (src/tools.ts), called directly, without the JSON-RPC transport.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "../../src/auth.ts";
import { callTool, TOOLS, ToolError, UNTRUSTED } from "../../src/tools.ts";
import { env, useWorker } from "../worker.ts";

useWorker({ seed: true });

const viewerOfA: Principal = { kind: "user", id: "v", name: "Viewer", role: "viewer", games: ["A"], write: false };

// The refusal names only the games the principal may see, so it tells nothing about game B.
const refusal = async (args: Record<string, unknown>) => {
	try {
		await callTool(env, viewerOfA, "get_game_report", args, "http://x");
	} catch (e) {
		assert.ok(e instanceof ToolError, `a ToolError, not ${String(e)}`);
		return e.message;
	}
	assert.fail("callTool answered for a game the principal can't see");
};

test("callTool refuses a game the principal can't see", async () => {
	for (const game of ["B", "Game B"]) {
		const message = await refusal({ game });
		assert.match(message, new RegExp(`No game matches "${game}"`));
		assert.match(message, /Game A \(A\)/);
		assert.doesNotMatch(message, /\(B\)/);
	}
	const report = await callTool(env, viewerOfA, "get_game_report", { game: "A", days: 7 }, "http://x");
	assert.deepEqual(report.game, { id: "A", name: "Game A" });
	assert.equal(report.untrusted_text, UNTRUSTED);
});

test("callTool refuses unknown tools and arguments with the fix", async () => {
	await assert.rejects(callTool(env, viewerOfA, "drop_tables", {}, "http://x"), (e: unknown) => {
		assert.ok(e instanceof ToolError);
		assert.match(e.message, /Unknown tool "drop_tables"\. Available: list_games, /);
		return true;
	});
	await assert.rejects(callTool(env, viewerOfA, "get_game_config", { game: "A", gmae: "B" }, "http://x"), {
		message: 'Unknown argument "gmae". get_game_config takes: game.',
	});
	assert.ok(TOOLS.some((t) => t.name === "get_game_report"));
});

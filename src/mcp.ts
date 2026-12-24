// MCP server at POST /mcp (Streamable HTTP, JSON responses, stateless: no sessions, every request stands alone).
// This is the JSON-RPC transport only: the tools, their arguments and their permission checks live in src/tools.ts,
// which the admin's agent shares.

import type { Principal } from "./auth.ts";
import { callTool, type Json, TOOLS, ToolError, UNTRUSTED } from "./tools.ts";
import { asText } from "./validate.ts";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const rpc = (id: unknown, body: Json) => Response.json({ jsonrpc: "2.0", id, ...body });
const rpcError = (id: unknown, code: number, message: string, status = 200) =>
	Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, { status });

export async function handleMcp(req: Request, env: Env, self: string, principal: Principal): Promise<Response> {
	if (req.method !== "POST")
		return new Response("Use POST for MCP requests.", { status: 405, headers: { allow: "POST" } });
	// DNS-rebinding guard: browsers send Origin; only accept our own.
	const origin = req.headers.get("origin");
	if (origin && URL.parse(origin)?.host !== new URL(req.url).host)
		return rpcError(null, -32600, "Origin not allowed", 403);

	let msg: Json;
	try {
		msg = await req.json();
	} catch {
		return rpcError(null, -32700, "Parse error: body must be one JSON-RPC message", 400);
	}
	if (Array.isArray(msg) || typeof msg !== "object" || msg === null)
		return rpcError(null, -32600, "Send one JSON-RPC message per request; batches are not supported", 400);
	if (msg.id === undefined || msg.method === undefined) return new Response(null, { status: 202 }); // notification or response

	const { id, method } = msg;
	const params = (msg.params ?? {}) as Json;
	switch (method) {
		case "initialize": {
			const asked = asText(params.protocolVersion);
			return rpc(id, {
				result: {
					protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
					capabilities: { tools: { listChanged: false } },
					serverInfo: { name: "maywind", title: "Maywind game analytics", version: "0.1.0" },
					instructions:
						"Maywind holds anonymous play data for the user's games. Start with get_game_report for any 'how is my game doing' question; " +
						"use list_games if you don't know the game or to see whether events are still arriving; search_errors for crashes; get_metric for one number over time (metric event_count with an event name for one custom event); get_game_config and update_game_config to read and tune live settings and rules; get_experiment for 'did the test work'; " +
						"set_up_game to add Maywind to a new game. All days are UTC. " +
						UNTRUSTED,
				},
			});
		}
		case "ping":
			return rpc(id, { result: {} });
		case "tools/list":
			return rpc(id, { result: { tools: TOOLS } });
		case "tools/call": {
			const name = asText(params.name);
			if (!TOOLS.some((t) => t.name === name))
				return rpcError(id, -32602, `Unknown tool "${name}". Available: ${TOOLS.map((t) => t.name).join(", ")}.`);
			const args = (params.arguments ?? {}) as Json;
			try {
				const data = await callTool(env, principal, name, args, self);
				return rpc(id, {
					result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data },
				});
			} catch (e) {
				if (!(e instanceof ToolError)) {
					// Not the agent's mistake. The details go to the Worker log, never to the agent.
					console.error(JSON.stringify({ message: "mcp internal error", tool: name, error: String(e) }));
					return rpcError(
						id,
						-32603,
						"Maywind hit an internal error running this tool. Retry once; if it fails again, tell the user to check the Worker log.",
					);
				}
				// Logged so the most common agent mistakes show up in Workers Logs.
				console.log(JSON.stringify({ message: "mcp tool error", tool: name, error: e.message }));
				return rpc(id, { result: { content: [{ type: "text", text: e.message }], isError: true } });
			}
		}
		default:
			return rpcError(id, -32601, `Method not found: ${asText(method)}`);
	}
}

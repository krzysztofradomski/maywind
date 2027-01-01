// Source maps: what turns a minified stack's index-Ks-ZzjNn.js:1:20731 back into src/boss.ts:42:7. Kept in KV by game and
// file name, for members who analyse. The Worker only keeps them: the admin reads stacks through them
// (admin/src/sourcemap.ts), as parsing megabytes of JSON would take more CPU time than a free Worker has.

import { HttpError } from "./http.ts";

/** KV holds at most 25 MB a value. */
export const MAX_MAP_BYTES = 20 * 1024 * 1024;
export const MAP_DAYS = 90;
// ponytail: one request can't make endless KV calls. A game with more maps than this leaves the rest to expire.
const MAX_DELETED = 500;

const prefix = (projectId: string) => `map:${projectId}:`;

function keyOf(projectId: string, file: string): string {
	if (!/^[\w.~-]{1,150}\.map$/.test(file))
		throw new HttpError(
			400,
			"Use the map's file name, such as index-Ks-ZzjNn.js.map: letters, digits and . _ ~ - only.",
		);
	return prefix(projectId) + file;
}

export async function saveMap(keys: KVNamespace, projectId: string, file: string, req: Request): Promise<void> {
	const key = keyOf(projectId, file);
	const size = req.headers.get("content-length");
	if (size === null) throw new HttpError(411, "Send the map with its Content-Length.");
	const tooBig = new HttpError(413, `A source map can be at most ${MAX_MAP_BYTES / 1024 / 1024} MB.`);
	if (Number(size) > MAX_MAP_BYTES) throw tooBig;
	const bytes = new Uint8Array(await req.arrayBuffer());
	if (bytes.length > MAX_MAP_BYTES) throw tooBig;
	if (!/^\s*\{/.test(new TextDecoder().decode(bytes.subarray(0, 100))))
		throw new HttpError(400, "That is not a source map: it should be a JSON object.");
	await keys.put(key, bytes, { expirationTtl: MAP_DAYS * 86400 });
}

export async function readMap(keys: KVNamespace, projectId: string, file: string): Promise<ReadableStream> {
	const map = await keys.get(keyOf(projectId, file), "stream");
	if (!map) throw new HttpError(404, "This game has no source map of that name.");
	return map;
}

/** For a deleted game. What can't be deleted now, such as past a day's free KV deletes, expires by itself. */
export async function deleteMaps(keys: KVNamespace, projectId: string): Promise<void> {
	try {
		const { keys: found } = await keys.list({ prefix: prefix(projectId), limit: MAX_DELETED });
		await Promise.all(found.map(({ name }) => keys.delete(name)));
	} catch (e) {
		console.error(JSON.stringify({ message: "source maps left to expire", game: projectId, error: String(e) }));
	}
}

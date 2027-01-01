// An error's stack as the admin shows it: read through the build's source maps when the game has them (sourcemap.ts).
// Stacks come from games: they are shown as text, never as markup.
import { useEffect, useState } from "preact/hooks";
import { api } from "./lib.ts";
import { filesIn, readableStack, type SourceMap, slimMap } from "./sourcemap.ts";
import { useChange } from "./team.tsx";

// What was asked for since the page was opened, by game and file: a map, or null when the game has none.
const asked = new Map<string, Promise<SourceMap | null>>();
// Stacks can name any number of files, as anyone with the game's key can send one.
const MAX_FILES = 20;

function mapOf(gameId: string, file: string): Promise<SourceMap | null> {
	const path = `/games/${gameId}/maps/${encodeURIComponent(file)}.map`;
	const known = asked.get(path);
	if (known) return known;
	const map = api<unknown>(path).then(
		(data) => slimMap(JSON.stringify(data)),
		() => null,
	);
	asked.set(path, map);
	return map;
}

/** The source maps for what `stacks` name, and the files that have none. Asks for nothing unless `on`. */
export function useMaps(gameId: string, stacks: (string | null)[], on: boolean) {
	const files = on ? filesIn(stacks.join("\n")).slice(0, MAX_FILES) : [];
	const [found, setFound] = useState<{ maps: Map<string, SourceMap>; missing: string[] }>({
		maps: new Map(),
		missing: [],
	});
	const [round, again] = useState(0);
	const wanted = files.join("/"); // no file's name holds one
	// `round` asks again once a map was added
	useEffect(() => {
		let alive = true;
		const names = wanted ? wanted.split("/") : [];
		void Promise.all(names.map((file) => mapOf(gameId, file))).then((all) => {
			if (!alive) return;
			const maps = new Map<string, SourceMap>();
			for (const [i, map] of all.entries()) if (map) maps.set(names[i], map);
			setFound({ maps, missing: names.filter((file) => !maps.has(file)) });
		});
		return () => {
			alive = false;
		};
	}, [gameId, wanted, round]);
	return { ...found, reload: () => again((n) => n + 1) };
}

export function Stack({ detail, maps }: { detail: string; maps: ReadonlyMap<string, SourceMap> }) {
	const readable = readableStack(detail, maps);
	if (readable === detail) return <pre>{detail}</pre>;
	return (
		<>
			<pre>{readable}</pre>
			<details class="assent">
				<summary class="muted">As the game sent it</summary>
				<pre>{detail}</pre>
			</details>
		</>
	);
}

/** Asks for the maps of the files that have none, and keeps them without the source code they may hold. */
export function AddMaps({ gameId, missing, added }: { gameId: string; missing: string[]; added: () => void }) {
	const { busy, error, run } = useChange();
	const [count, setCount] = useState(0);
	const add = async (files: File[]) => {
		setCount(0);
		await run(async () => {
			for (const file of files) {
				const map = slimMap(await file.text());
				if (!map) throw new Error(`${file.name} is not a source map this can read.`);
				const path = `/games/${gameId}/maps/${encodeURIComponent(file.name)}`;
				await api(path, { method: "PUT", body: map });
				asked.set(path, Promise.resolve(map));
				setCount((n) => n + 1);
				added();
			}
		});
	};
	return (
		<div class="field">
			<span>
				No source map for <span class="mono">{missing.slice(0, 3).join(", ")}</span>
				{missing.length > 3 && ` and ${missing.length - 3} more`}. Add the .map files of that build to see the files and
				lines you wrote.{" "}
				<a href="https://maywind.app/docs/errors-and-stacks/#source-maps" target="_blank" rel="noreferrer">
					How to make them
				</a>
			</span>
			<input
				type="file"
				aria-label="Source maps"
				accept=".map"
				multiple
				disabled={busy}
				onChange={(e) => add([...(e.currentTarget.files ?? [])])}
			/>
			{error && <p class="err">{error}</p>}
			{count > 0 && (
				<p class="muted" role="status">
					Added {count} {count === 1 ? "map" : "maps"}.
				</p>
			)}
		</div>
	);
}

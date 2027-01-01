// Reads a minified stack through the build's source maps: index-Ks-ZzjNn.js:1:20731 becomes src/boss.ts:42:7. Runs in the
// browser, as the Worker only keeps the maps (src/sourcemaps.ts). Stacks are text sent by games: a place that makes no
// sense stays as it came, and so does everything else in the stack.

export type SourceMap = { version?: number; sources: (string | null)[]; names?: string[]; mappings: string };

/** A source map without what isn't needed here, the source code above all. Null for anything else. */
export function slimMap(text: string): SourceMap | null {
	let map: unknown;
	try {
		map = JSON.parse(text);
	} catch {
		return null;
	}
	if (!map || typeof map !== "object" || !("sources" in map) || !("mappings" in map)) return null;
	const { sources, mappings } = map;
	if (!Array.isArray(sources) || typeof mappings !== "string") return null;
	return { version: 3, sources: sources.map((s) => (typeof s === "string" ? s : null)), names: [], mappings };
}

// The places in a stack: what stands between spaces, brackets and Firefox's @, when it ends in a script's name, line and
// column. Split first and matched whole after, so hostile text can't make the pattern run long.
const TOKEN = /[^\s()@]+/g;
function placeIn(token: string): { file: string; line: number; column: number } | null {
	const last = token.split(/[\\/]/).at(-1) ?? "";
	const m = /^([^:]+\.[cm]?js):(\d{1,9}):(\d{1,9})$/.exec(last);
	return m && { file: m[1], line: Number(m[2]), column: Number(m[3]) };
}

/** The script files a stack names, once each. */
export function filesIn(stack: string | null): string[] {
	const files = (stack?.match(TOKEN) ?? []).map((token) => placeIn(token)?.file);
	return [...new Set(files)].filter((file) => file !== undefined);
}

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE = new Map(Array.from({ length: 64 }, (_, i) => [DIGITS.charCodeAt(i), i]));

// Each built line's parts, four numbers each: the column it starts at, and the source (-1 for none), line and column it
// was written at, all from 0. Numbers in a map are base64 VLQ, each relative to the one before it.
function decode(mappings: string): number[][] {
	const lines: number[][] = [[]];
	let [column, source, line, from] = [0, 0, 0, 0];
	let part: number[] = [];
	let [value, shift] = [0, 0];
	const end = () => {
		if (part.length) {
			column += part[0];
			if (part.length >= 4) {
				source += part[1];
				line += part[2];
				from += part[3];
			}
			lines[lines.length - 1].push(column, part.length >= 4 ? source : -1, line, from);
		}
		part = [];
	};
	for (let i = 0; i < mappings.length; i++) {
		const c = mappings[i];
		if (c === "," || c === ";") {
			end();
			if (c === ";") {
				lines.push([]);
				column = 0;
			}
			continue;
		}
		const digit = VALUE.get(mappings.charCodeAt(i));
		if (digit === undefined) return lines; // not a source map from here on
		value += (digit & 31) * 2 ** shift;
		shift += 5;
		if (digit & 32) continue;
		part.push(value % 2 ? -Math.floor(value / 2) : value / 2);
		value = shift = 0;
	}
	end();
	return lines;
}
const decoded = new WeakMap<SourceMap, number[][]>();

// Where a built place, counted from 1 as stacks do, was written. A part reaches to the start of the next one.
function origin(map: SourceMap, line: number, column: number): string | null {
	let lines = decoded.get(map);
	if (!lines) {
		lines = decode(map.mappings);
		decoded.set(map, lines);
	}
	const parts = lines[line - 1] ?? [];
	let at = -1;
	for (let i = 0; i < parts.length && parts[i] < column; i += 4) at = i;
	const source = at < 0 ? null : map.sources[parts[at + 1]];
	return source ? `${source.replace(/^(?:\.{1,2}\/)+/, "")}:${parts[at + 2] + 1}:${parts[at + 3] + 1}` : null;
}

/** The stack with each place in a file that has a map, by the file's name, replaced by where it was written. */
export function readableStack(stack: string, maps: ReadonlyMap<string, SourceMap>): string {
	return stack.replace(TOKEN, (token) => {
		const place = placeIn(token);
		const map = place && maps.get(place.file);
		return (map && origin(map, place.line, place.column)) ?? token;
	});
}

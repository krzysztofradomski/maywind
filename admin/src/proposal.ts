// What applying an agent's proposal would change in the live config, key by key and rule by rule. The proposal comes
// from a model that may have read game text, so the person must see every change whole: keys are compared as own keys
// only (a key named "constructor" is a key like any other), and values are never shortened.

export type Rule = { id: string; name?: string; rollout?: number; [more: string]: unknown };
export type Live = { version: number; values: Record<string, unknown>; rules: Rule[] };
export type Row = { kind: "Added" | "Changed" | "Removed"; name: string; detail: string };

const show = (v: unknown) => JSON.stringify(v) ?? "undefined";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function proposalDiff(live: Live, p: { values: Record<string, unknown>; rules?: Rule[] }): Row[] {
	const rows: Row[] = [];
	for (const [k, v] of Object.entries(p.values)) {
		if (!Object.hasOwn(live.values, k)) rows.push({ kind: "Added", name: k, detail: show(v) });
		else if (!same(live.values[k], v))
			rows.push({ kind: "Changed", name: k, detail: `${show(live.values[k])} → ${show(v)}` });
	}
	for (const [k, v] of Object.entries(live.values))
		if (!Object.hasOwn(p.values, k)) rows.push({ kind: "Removed", name: k, detail: show(v) });
	if (p.rules) {
		const was = new Map(live.rules.map((r) => [r.id, r]));
		const now = new Map(p.rules.map((r) => [r.id, r]));
		const label = (r: Rule) => `rule “${r.name ?? r.id}”`;
		for (const r of p.rules) {
			const old = was.get(r.id);
			if (!old) rows.push({ kind: "Added", name: label(r), detail: show(r) });
			else if (!same(old, r)) rows.push({ kind: "Changed", name: label(r), detail: `${show(old)} → ${show(r)}` });
		}
		for (const r of live.rules) if (!now.has(r.id)) rows.push({ kind: "Removed", name: label(r), detail: show(r) });
	}
	return rows;
}

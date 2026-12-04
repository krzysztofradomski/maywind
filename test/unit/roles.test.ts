// Permission to add games (src/roles.ts), including scope and write restrictions.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as roles from "../../src/roles.ts";

test("adding games requires manage_games and access to every game, with the owner scope override", () => {
	for (const role of ["owner", "admin", "editor", "viewer"] as const)
		for (const games of ["*", ["A"], []] as const)
			for (const write of [true, false]) {
				const principal: roles.Principal = {
					kind: "user",
					id: "u",
					name: "u",
					role,
					games: games === "*" ? games : [...games],
					write,
				};
				assert.equal(roles.canAddGames(principal), write && (role === "owner" || (role === "admin" && games === "*")));
			}
});

test("changing dashboard templates, which every game shares, needs an owner or an admin with every game", () => {
	for (const role of ["owner", "admin", "editor", "viewer"] as const)
		for (const games of ["*", ["A"]] as const)
			for (const write of [true, false])
				for (const kind of ["user", "api_token", "share"] as const) {
					const p: roles.Principal = {
						kind,
						id: "u",
						name: "u",
						role,
						games: games === "*" ? games : [...games],
						write,
					};
					assert.equal(
						roles.canEditTemplates(p),
						kind !== "share" && write && (role === "owner" || (role === "admin" && games === "*")),
						`${kind} ${role} ${String(games)} ${write}`,
					);
				}
});

test("containing access compares role rank and the complete game scope", () => {
	const caller: roles.Principal = { kind: "user", id: "u", name: "Admin", role: "admin", games: ["A"], write: true };
	assert.equal(roles.contains(caller, { role: "viewer", games: ["A"] }), true);
	assert.equal(roles.contains(caller, { role: "admin", games: [] }), true);
	assert.equal(roles.contains(caller, { role: "viewer", games: ["B"] }), false);
	assert.equal(roles.contains(caller, { role: "admin", games: "*" }), false);
	assert.equal(roles.contains(caller, { role: "owner", games: ["A"] }), false);
	assert.equal(roles.contains({ ...caller, games: "*" }, { role: "admin", games: ["B"] }), true);
	assert.equal(roles.contains({ ...caller, games: "*" }, { role: "admin", games: "*" }), true);
	assert.equal(roles.contains({ ...caller, role: "owner", games: [] }, { role: "owner", games: "*" }), true);
	assert.equal(roles.contains({ ...caller, kind: "admin_token", games: [] }, { role: "owner", games: "*" }), true);
});

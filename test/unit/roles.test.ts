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

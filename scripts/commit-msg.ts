// Commit titles follow Conventional Commits 1.0.0 (https://www.conventionalcommits.org/en/v1.0.0/):
// `type(scope)!: description`. Run by .githooks/commit-msg on the message git is about to save.
import { readFileSync } from "node:fs";

const TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"];
const TITLE = new RegExp(`^(${TYPES.join("|")})(\\([\\w./-]+\\))?!?: \\S`);
// Titles git writes itself: merges, reverts, and rebase --autosquash fixups.
const GIT = /^(Merge |Revert "|fixup! |squash! |amend! )/;

/** Why a commit title is refused, or null when it is fine. */
export function check(title: string): string | null {
	if (TITLE.test(title) || GIT.test(title)) return null;
	return `"${title}" is not a Conventional Commits title. Write type(scope)!: description, where type is one of ${TYPES.join(", ")}; the scope and ! (a breaking change) are optional. See https://www.conventionalcommits.org/en/v1.0.0/`;
}

if (import.meta.main) {
	const title =
		readFileSync(process.argv[2] ?? "", "utf8")
			.split("\n")
			.find((line) => !line.startsWith("#")) ?? "";
	const refused = check(title.trim());
	if (refused) {
		console.error(refused);
		process.exit(1);
	}
}

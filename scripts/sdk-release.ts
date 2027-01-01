// What a GitHub release of the SDKs carries besides the C/C++ archives, which are built per platform in
// .github/workflows/sdk-release.yml. After the build:
//   node scripts/sdk-release.ts sdk-v1.2.3    writes sdk/dist/release/: maywind.js, maywind.d.ts, maywind-godot.zip, notes.md
// The names carry no version, so https://github.com/<repo>/releases/latest/download/<name> is always the newest.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SDK_VERSIONS } from "../src/metrics.ts";
import { zip } from "./site.ts";

const REPOSITORY = "https://github.com/krzysztofradomski/maywind";
const ADDON = "sdk/godot/addons/maywind";

function notes(tag: string): string {
	const v = SDK_VERSIONS;
	return `Every Maywind SDK, at the version in this release.

| SDK        | Version | How to get it |
| ---------- | ------- | ------------- |
| TypeScript | ${v.ts} | \`maywind.js\` and \`maywind.d.ts\` below |
| Rust       | ${v.rust} | \`maywind = { git = "${REPOSITORY}", tag = "${tag}" }\` |
| Swift      | ${v.swift} | Swift Package Manager, from this repository: see sdk/swift/README.md |
| Godot      | ${v.godot} | \`maywind-godot.zip\` below: unzip it into the project, then enable the plugin |
| C and C++  | ${v.cpp} | \`maywind-cpp-<platform>.tar.gz\` below. If there is no archive for your platform, build it from source: see sdk/cpp/README.md |

The newest release's files are always at ${REPOSITORY}/releases/latest/download/maywind.js (and the other names).
Deploy the Worker of this version before you ship a game built with these SDKs.
What changed, a day at a time: ${REPOSITORY}/blob/${tag}/CHANGELOG.md
`;
}

/** The files a release of `tag` carries besides the C/C++ archives, by name. */
export function releaseFiles(tag: string): { name: string; data: Uint8Array }[] {
	const addon = readdirSync(ADDON)
		.sort()
		.map((f) => ({ name: `addons/maywind/${f}`, data: readFileSync(join(ADDON, f)) }));
	return [
		{ name: "maywind.js", data: readFileSync("public/sdk/maywind.js") },
		{ name: "maywind.d.ts", data: readFileSync("public/sdk/maywind.d.ts") },
		{ name: "maywind-godot.zip", data: zip(addon) },
		{ name: "notes.md", data: Buffer.from(notes(tag)) },
	];
}

if (import.meta.main) {
	const tag = process.argv[2];
	if (!tag?.startsWith("sdk-v")) throw new Error("usage: node scripts/sdk-release.ts sdk-v<version>");
	mkdirSync("sdk/dist/release", { recursive: true });
	for (const f of releaseFiles(tag)) writeFileSync(join("sdk/dist/release", f.name), f.data);
}

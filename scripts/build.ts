// Builds everything the Worker serves from ./public: the admin app, the SDK and the example page.
//   node scripts/build.ts          one build
//   node scripts/build.ts --watch  rebuild the admin app on change
// Vite bundles the admin app and the landing page's script; tsc compiles the SDK; Wrangler bundles the Worker.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { build, type InlineConfig } from "vite";
import { buildDemoData } from "./demo-data.ts";
import { buildSite } from "./site.ts";

const watch = process.argv.includes("--watch");
rmSync("public", { recursive: true, force: true });
mkdirSync("public/sdk", { recursive: true });

// The SDK ships as one file: sdk/wire.ts (the format it shares with the Worker) is inlined above sdk/maywind.ts.
const sdk = readFileSync("sdk/maywind.ts", "utf8");
// The import may run over several lines (the formatter wraps it), so match up to its semicolon.
const wireImport = /^import [^;]* from "\.\/wire\.ts";\n/m;
if (!wireImport.test(sdk)) throw new Error("build: sdk/maywind.ts must import ./wire.ts in one import statement");
// A one-line constant named nowhere else (but in comments) is the Worker's alone: it stays out of the SDK, with its comment.
const wire = readFileSync("sdk/wire.ts", "utf8");
const code = (sdk + wire).replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
const named = (name: string) => code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
const shared = wire.replace(/(?:^\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n)?^export const (\w+).*;\n/gm, (all, name: string) =>
	named(name) > 1 ? all : "",
);
mkdirSync("sdk/dist", { recursive: true });
// Its types stay exported (games name Platform); its constants become internals, so they are not public SDK API.
writeFileSync(
	"sdk/dist/maywind.ts",
	sdk.replace(wireImport, () => shared.replace(/^export const /gm, "const ")),
);
execFileSync("pnpm", ["exec", "tsc", "-p", "sdk"], { stdio: "inherit" });
// A small script that is not part of the admin bundle: one TypeScript file in, one JavaScript file out.
const script = (entry: string, outDir: string, file: string, format: "iife" | "es", more: InlineConfig = {}) =>
	build({
		configFile: false,
		logLevel: "warn",
		...more,
		build: {
			lib: { entry, formats: [format], name: "script", fileName: () => file },
			outDir,
			emptyOutDir: false,
			copyPublicDir: false,
			target: "es2022",
			...more.build,
		},
	});

// Sets the theme before first paint. A classic script of its own, so the admin page needs no inline script;
// it lands in admin/public, which the admin build below copies as it is.
await script("admin/theme.ts", "admin/public", "theme.js", "iife");

// The public demo's canned data (see scripts/demo-data.ts). Making it takes most of a minute, so it is only
// made again when something it is made from has changed: the Worker, the wire format, the dashboards or itself.
const demoData = "admin/public/demo-data";
const madeFrom = [
	...["src", "migrations"].flatMap((dir) => readdirSync(dir).map((f) => `${dir}/${f}`)),
	"sdk/wire.ts",
	"admin/src/presets.ts",
	"admin/src/lib.ts",
	"admin/src/demo.ts",
	"scripts/demo-data.ts",
];
const madeAt = existsSync(`${demoData}/index.json`) ? statSync(`${demoData}/index.json`).mtimeMs : 0;
if (madeFrom.some((f) => statSync(f).mtimeMs > madeAt)) {
	const { bytes } = await buildDemoData(demoData);
	console.log(`demo data: ${Math.round(bytes / 1024)} KB of canned answers for the public demo`);
}

// The admin app, by Vite (vite.config.ts): index.html, the bundle, and what is in admin/public.
await build({ build: { minify: !watch, sourcemap: watch, watch: watch ? {} : null }, logLevel: "warn" });

// The SDK example page. Its script imports the SDK's source for the types; in the built file that import is the
// SDK the Worker serves, so the page exercises exactly what a game would download. Left readable on purpose.
mkdirSync("public/example", { recursive: true });
cpSync("example/index.html", "public/example/index.html");
await script("example/main.ts", "public/example", "main.js", "es", {
	plugins: [
		{
			name: "served-sdk",
			enforce: "pre",
			resolveId: (id) => (id.endsWith("sdk/maywind.ts") ? { id: "/sdk/maywind.js", external: "absolute" } : null),
		},
	],
	build: { minify: false },
});

// The public status page (status/): its script is built like the example's, and loaded only from its own address.
mkdirSync("public/status", { recursive: true });
cpSync("status/index.html", "public/status/index.html");
await script("status/main.ts", "public/status", "main.js", "es");

// The website (site/, from content/ by scripts/site.ts). The landing page shares the wind field and the fonts with
// the admin. Classic scripts, not modules, so a page also works when opened straight from disk.
await script("site/hero.ts", "site", "hero.js", "iife");
await script("site/site.ts", "site", "site.js", "iife");
mkdirSync("site/fonts", { recursive: true });
cpSync(
	"node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2",
	"site/fonts/bricolage.woff2",
);
cpSync("node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2", "site/fonts/geist.woff2");
cpSync(
	"node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
	"site/fonts/geist-mono.woff2",
);
const site = await buildSite();
if (site.broken.length) throw new Error(`site: links that lead nowhere:\n${site.broken.join("\n")}`);
console.log(`site: ${site.pages} pages`);

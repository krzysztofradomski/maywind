// Builds everything the Worker serves from ./public: the admin app, the SDK and the example page.
//   node scripts/build.mjs          one build
//   node scripts/build.mjs --watch  rebuild the admin app on change
// Vite bundles the admin app and the landing page's script; tsc compiles the SDK; Wrangler bundles the Worker.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "vite";

const watch = process.argv.includes("--watch");
rmSync("public", { recursive: true, force: true });
mkdirSync("public/sdk", { recursive: true });

// The SDK ships as one file: sdk/wire.ts (the format it shares with the Worker) is inlined above sdk/maywind.ts.
const sdk = readFileSync("sdk/maywind.ts", "utf8");
// The import may run over several lines (the formatter wraps it), so match up to its semicolon.
const wireImport = /^import [^;]* from "\.\/wire\.ts";\n/m;
if (!wireImport.test(sdk)) throw new Error("build: sdk/maywind.ts must import ./wire.ts in one import statement");
mkdirSync("sdk/dist", { recursive: true });
// Its types stay exported (games name Platform); its constants become internals, so they are not public SDK API.
writeFileSync(
	"sdk/dist/maywind.ts",
	sdk.replace(wireImport, () => readFileSync("sdk/wire.ts", "utf8").replace(/^export const /gm, "const ")),
);
execFileSync("pnpm", ["exec", "tsc", "-p", "sdk"], { stdio: "inherit" });
cpSync("example", "public/example", { recursive: true });
// The admin app, by Vite (vite.config.ts): index.html, the bundle, and what is in admin/public.
await build({ build: { minify: !watch, sourcemap: watch, watch: watch ? {} : null }, logLevel: "warn" });

// The landing page (site/) shares the wind field and the fonts with the admin.
// A classic script, not a module, so the page also works when opened straight from disk.
await build({
	configFile: false,
	logLevel: "warn",
	build: {
		lib: { entry: "site/hero.ts", formats: ["iife"], name: "hero", fileName: () => "hero.js" },
		outDir: "site",
		emptyOutDir: false,
		copyPublicDir: false,
		target: "es2022",
	},
});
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

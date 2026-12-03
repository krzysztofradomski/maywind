// Builds everything the Worker serves from ./public: the admin app, the SDK and the example page.
//   node scripts/build.mjs          one build
//   node scripts/build.mjs --watch  rebuild the admin app on change

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { context } from "esbuild";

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
for (const f of ["index.html", "theme.js", "_headers"]) cpSync(`admin/${f}`, `public/${f}`);

const ctx = await context({
	entryPoints: ["admin/src/main.tsx"],
	outdir: "public/assets",
	bundle: true,
	format: "esm",
	target: "es2022",
	minify: !watch,
	sourcemap: watch,
	jsx: "automatic",
	jsxImportSource: "preact",
	loader: { ".woff2": "file" },
	assetNames: "[name]",
	logLevel: "info",
});
if (watch) await ctx.watch();
else {
	await ctx.rebuild();
	await ctx.dispose();
}

// The landing page (site/) shares the wind field and the fonts with the admin.
// A classic script, not a module, so the page also works when opened straight from disk.
const site = await context({
	entryPoints: ["site/hero.ts"],
	outfile: "site/hero.js",
	bundle: true,
	format: "iife",
	target: "es2022",
	minify: true,
	logLevel: "warning",
});
await site.rebuild();
await site.dispose();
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

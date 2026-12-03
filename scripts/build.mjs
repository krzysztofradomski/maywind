// Builds everything the Worker serves from ./public: the admin app, the SDK and the example page.
//   node scripts/build.mjs          one build
//   node scripts/build.mjs --watch  rebuild the admin app on change
import { context } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";

const watch = process.argv.includes("--watch");
rmSync("public", { recursive: true, force: true });
mkdirSync("public/sdk", { recursive: true });

execFileSync("npx", ["tsc", "-p", "sdk"], { stdio: "inherit" });
cpSync("sdk/dist/maywind.js", "public/sdk/maywind.js");
cpSync("sdk/dist/maywind.d.ts", "public/sdk/maywind.d.ts");
cpSync("example", "public/example", { recursive: true });
cpSync("admin/index.html", "public/index.html");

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
else { await ctx.rebuild(); await ctx.dispose(); }

// The landing page (site/) shares the wind field and the fonts with the admin.
// A classic script, not a module, so the page also works when opened straight from disk.
const site = await context({ entryPoints: ["site/hero.ts"], outfile: "site/hero.js", bundle: true, format: "iife", target: "es2022", minify: true, logLevel: "warning" });
await site.rebuild(); await site.dispose();
mkdirSync("site/fonts", { recursive: true });
cpSync("node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2", "site/fonts/bricolage.woff2");
cpSync("node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2", "site/fonts/geist.woff2");
cpSync("node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2", "site/fonts/geist-mono.woff2");

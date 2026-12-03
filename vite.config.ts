// Builds the admin app (admin/) into ./public, which the Worker serves.
// The Worker itself is bundled by Wrangler and the SDK is compiled by tsc: see scripts/build.ts.
import { defineConfig } from "vite";

export default defineConfig({
	root: "admin",
	// admin/public (_headers, and theme.js built from admin/theme.ts) is copied as it is.
	oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
	build: {
		outDir: "../public",
		// scripts/build.ts empties ./public once and also puts the SDK and the example page there.
		emptyOutDir: false,
		target: "es2022",
		// Every browser that runs es2022 preloads modules by itself.
		modulePreload: { polyfill: false },
		rolldownOptions: {
			output: {
				// Fixed names: the files are served with revalidation, and the dev script and tests look for them.
				entryFileNames: "assets/main.js",
				assetFileNames: (asset) => (asset.names[0]?.endsWith(".css") ? "assets/main.css" : "assets/[name][extname]"),
			},
		},
	},
});

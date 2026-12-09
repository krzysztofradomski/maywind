// The Deploy to Cloudflare button: it deploys the top-level settings of wrangler.jsonc, and its setup form describes
// each variable, secret and binding from package.json's "cloudflare.bindings".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { experimental_readRawConfig } from "wrangler";

const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
const described = (JSON.parse(readFileSync("package.json", "utf8")) as { cloudflare: { bindings: object } }).cloudflare
	.bindings;

test("every variable and required secret the button asks for has a description in package.json", () => {
	const asked = [...Object.keys(rawConfig.vars ?? {}), ...(rawConfig.secrets?.required ?? [])];
	const missing = asked.filter((name) => !Object.hasOwn(described, name));
	assert.deepEqual(missing, [], "add these to cloudflare.bindings in package.json");
});

test("the button's deployment signs in with passwords: Cloudflare Access is off until both its settings are set", () => {
	assert.equal(rawConfig.vars?.ACCESS_TEAM_DOMAIN, "");
	assert.equal(rawConfig.vars?.ACCESS_AUD, "");
});

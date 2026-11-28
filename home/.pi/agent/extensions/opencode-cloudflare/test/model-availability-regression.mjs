import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const originalFetch = globalThis.fetch;
const originalPath = process.env.PATH;
const dir = mkdtempSync(join(tmpdir(), "gateway-model-test-"));
const model = {
	id: "test-chat", providerID: "anthropic", name: "Test chat", api: { id: "claude-opus-4-6" },
	capabilities: { reasoning: true, toolcall: true, input: { image: true }, output: { text: true } },
	limit: { context: 100000, output: 10000 }, options: { speed: "fast" },
	cost: { input: 10, output: 20, cache: { read: 1, write: 2 } },
};
writeFileSync(join(dir, "opencode"), `#!/bin/sh\nprintf '%s\\n' '${"anthropic/test-chat\n" + JSON.stringify(model, null, 2)}'\n`, { mode: 0o700 });
process.env.PATH = dir;
let whitelist;
let blacklist = ["claude-sonnet-4-6"];
globalThis.fetch = async () => Response.json({
	config: {
		enabled_providers: ["anthropic", "cf"],
		provider: {
			anthropic: { models: { "claude-opus-4-6": { limit: { context: 300000 } } }, whitelist, blacklist },
			cf: { models: { "cloudflare/auto": { name: "Auto", reasoning: true, limit: { context: 100000, output: 10000 } } } },
		},
	},
});
try {
	const { refreshCatalog } = await import("../catalog.ts");
	const catalog = await refreshCatalog(true);
	assert.ok(catalog.models.some((entry) => entry.id === "claude-haiku-4-5"), "metadata overrides are not an allowlist");
	assert.ok(!catalog.models.some((entry) => entry.id === "claude-sonnet-4-6"), "blacklist is enforced");
	assert.equal(catalog.models.find((entry) => entry.id === "claude-opus-4-6").contextWindow, 300000);
	assert.equal(catalog.routes.get("cloudflare/auto").backend, "cf");
	assert.equal(catalog.routes.get("cloudflare/auto").api, "openai-completions");
	assert.equal(catalog.routes.get("cloudflare/auto").requestModelId, "cloudflare/auto");
	const alias = catalog.models.find((entry) => entry.id === "test-chat");
	assert.equal(alias.cost.input, 10);
	assert.equal(alias.compat.supportsMidConvoEffort, false);
	assert.equal(alias.compat.allowedFallbackModels, undefined);
	assert.equal(catalog.routes.get("test-chat").requestModelId, "claude-opus-4-6");
	assert.deepEqual(catalog.routes.get("test-chat").requestOptions, { speed: "fast" });
	whitelist = ["claude-opus-4-6"];
	const restricted = await refreshCatalog(true);
	assert.deepEqual(restricted.models.filter((entry) => entry.id !== "cloudflare/auto").map((entry) => entry.id), ["claude-opus-4-6"]);
	whitelist = undefined;
	blacklist = ["test-chat"];
	assert.ok(!(await refreshCatalog(true)).models.some((entry) => entry.id === "test-chat"));
	console.log("model availability regression checks passed");
} finally {
	globalThis.fetch = originalFetch;
	process.env.PATH = originalPath;
	rmSync(dir, { recursive: true, force: true });
}

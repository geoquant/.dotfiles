import assert from "node:assert/strict";
import { normalizeContext } from "@earendil-works/pi-ai/compat";
import { streamOpencodeCloudflare } from "../dispatch.ts";
import { clearGatewayConfigCache } from "../wellknown.ts";

// Saved replies carry the provider's visible api (`opencode-cloudflare`). Gemini refuses a
// replayed tool call without its thought signature, so the signature must survive replay.
const signature = "c2lnbmF0dXJl";
const bodies = [];

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	const url = typeof input === "string" ? input : input.url;
	if (url.endsWith("/.well-known/opencode")) {
		return new Response("gateway unavailable", { status: 503 });
	}
	bodies.push(JSON.parse(init.body));
	return new Response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n', {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
};

try {
	clearGatewayConfigCache();
	const model = {
		id: "gemini-2.5-flash",
		name: "Gemini 2.5 Flash",
		api: "opencode-cloudflare",
		provider: "opencode.cloudflare.dev",
		baseUrl: "https://opencode.cloudflare.dev",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000000,
		maxTokens: 64000,
	};
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const context = normalizeContext({
		messages: [
			{ role: "user", content: "read it", timestamp: 1 },
			{
				role: "assistant",
				api: model.api,
				provider: model.provider,
				model: model.id,
				content: [
					{ type: "thinking", thinking: "I should read", thinkingSignature: signature },
					{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" }, thoughtSignature: signature },
				],
				usage,
				stopReason: "toolUse",
				timestamp: 2,
			},
			{ role: "toolResult", toolCallId: "call_1", toolName: "read", content: [{ type: "text", text: "hi" }], isError: false, timestamp: 3 },
		],
	});

	for await (const event of streamOpencodeCloudflare(model, context, { apiKey: "token" })) {
		if (event.type === "error") throw new Error(event.error.errorMessage);
	}

	const modelTurn = bodies[0].contents.find((content) => content.role === "model");
	assert.ok(modelTurn, "expected the assistant reply to be replayed");
	const call = modelTurn.parts.find((part) => part.functionCall);
	assert.equal(call.thoughtSignature, signature, "tool call must keep its thought signature");
	const thought = modelTurn.parts.find((part) => part.thought);
	assert.equal(thought?.thoughtSignature, signature, "thinking must be replayed as a signed thought");

	console.log("google thought signature regression checks passed");
} finally {
	globalThis.fetch = originalFetch;
	clearGatewayConfigCache();
}

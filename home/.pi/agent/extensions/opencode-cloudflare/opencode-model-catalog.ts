import { spawnSync } from "node:child_process";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { Backend } from "./constants.ts";

/** OpenCode's resolved catalog includes model aliases and request options absent from Pi. */
export interface OpenCodeChatModel {
	backend: Exclude<Backend, "workers-ai" | "cf">;
	model: Extract<ProviderModelConfig, { compat?: unknown }>;
	requestModelId: string;
	requestOptions: Record<string, string>;
}

/** Read locally installed OpenCode metadata; never execute authentication or inference. */
export function readOpenCodeChatModels(): OpenCodeChatModel[] {
	const result = spawnSync("opencode", ["models", "--verbose"], {
		encoding: "utf8", timeout: 15000, maxBuffer: 16 * 1024 * 1024,
	});
	if (result.status !== 0) return [];
	const models: OpenCodeChatModel[] = [];
	// Each record starts after a provider/model line; JSON may contain nested objects.
	const records = result.stdout.split(/^[^\s{][^\n]*\n(?=\{)/m).slice(1);
	for (const record of records) {
		let value: unknown;
		try { value = JSON.parse(record); } catch { continue; }
		if (!value || typeof value !== "object") continue;
		const entry = value as Record<string, unknown>;
		const backend = entry.providerID;
		if (backend !== "anthropic" && backend !== "openai" && backend !== "google" && backend !== "xai") continue;
		if (typeof entry.id !== "string" || typeof entry.name !== "string") continue;
		const capabilities = entry.capabilities;
		const limit = entry.limit;
		const api = entry.api;
		if (!capabilities || typeof capabilities !== "object" || !limit || typeof limit !== "object" || !api || typeof api !== "object") continue;
		if (!("output" in capabilities) || !capabilities.output || typeof capabilities.output !== "object" || !("text" in capabilities.output) || capabilities.output.text !== true) continue;
		if (!("context" in limit) || typeof limit.context !== "number" || !("output" in limit) || typeof limit.output !== "number") continue;
		if (!("id" in api) || typeof api.id !== "string") continue;
		// Audio/live/embedding endpoints cannot implement a Pi coding-agent conversation.
		if (!("toolcall" in capabilities) || capabilities.toolcall !== true) continue;
		const input = "input" in capabilities ? capabilities.input : undefined;
		const images = input && typeof input === "object" && "image" in input && input.image === true;
		const options = entry.options;
		const requestOptions: Record<string, string> = {};
		if (options && typeof options === "object") {
			if ("speed" in options && typeof options.speed === "string") requestOptions.speed = options.speed;
			if ("serviceTier" in options && typeof options.serviceTier === "string") requestOptions.service_tier = options.serviceTier;
		}
		const cost = entry.cost;
		const cache = cost && typeof cost === "object" && "cache" in cost ? cost.cache : undefined;
		const rates = cost && typeof cost === "object"
			&& "input" in cost && typeof cost.input === "number"
			&& "output" in cost && typeof cost.output === "number"
			&& cache && typeof cache === "object"
			&& "read" in cache && typeof cache.read === "number"
			&& "write" in cache && typeof cache.write === "number"
			? { input: cost.input, output: cost.output, cacheRead: cache.read, cacheWrite: cache.write }
			: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
		models.push({
			backend, requestModelId: api.id, requestOptions,
			model: {
				id: entry.id, name: entry.name,
				reasoning: "reasoning" in capabilities && capabilities.reasoning === true,
				input: images ? ["text", "image"] : ["text"],
				contextWindow: limit.context, maxTokens: limit.output, cost: rates,
			},
		});
	}
	return models;
}

import { readOpenCodeChatModels } from "./opencode-model-catalog.ts";
import { getModels, type Api, type Model } from "@earendil-works/pi-ai/compat";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { DEFAULT_ROUTE_URLS, type Backend } from "./constants.ts";
import { getDefaultGatewayConfig, getGatewayConfig, stripRoutePrefix, type GatewayModelConfig } from "./wellknown.ts";

export interface RouteDescriptor {
	backend: Backend;
	api: Api;
	baseUrl: string;
	headers: Record<string, string>;
	requestModelId?: string;
	requestOptions?: Record<string, string>;
	compat?: Model<Api>["compat"];
}

export interface CatalogData {
	models: ProviderModelConfig[];
	routes: Map<string, RouteDescriptor>;
	counts: Record<Backend, number>;
}

const CURRENT_XAI_MODELS: Record<string, GatewayModelConfig & { cost?: Model<Api>["cost"] }> = {
	"grok-4.20-0309-non-reasoning": {
		name: "Grok 4.20 (Non-Reasoning)",
		attachment: true,
		reasoning: false,
		tool_call: true,
		limit: { context: 1000000, output: 30000 },
	},
	"grok-4.20-0309-reasoning": {
		name: "Grok 4.20 (Reasoning)",
		attachment: true,
		reasoning: true,
		tool_call: true,
		limit: { context: 1000000, output: 30000 },
	},
	"grok-4.3": {
		name: "Grok 4.3",
		attachment: true,
		reasoning: true,
		tool_call: true,
		limit: { context: 1000000, output: 30000 },
	},
	"grok-4.5": {
		name: "Grok 4.5",
		attachment: true,
		reasoning: true,
		tool_call: true,
		limit: { context: 500000, output: 500000 },
	},
	"grok-4.6": {
		name: "Grok 4.6",
		attachment: true,
		reasoning: true,
		tool_call: true,
		limit: { context: 500000, output: 500000 },
		cost: { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
	},
	"grok-4.7": {
		name: "Grok 4.7",
		attachment: true,
		reasoning: true,
		tool_call: true,
		limit: { context: 500000, output: 500000 },
		cost: { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
	},
	"grok-build-0.1": {
		name: "Grok Build 0.1",
		attachment: true,
		reasoning: true,
		tool_call: true,
		limit: { context: 256000, output: 256000 },
	},
};

const DEFAULT_WORKERS_MODELS: Record<string, GatewayModelConfig> = {
	"workers-ai/@cf/moonshotai/kimi-k2.5": {
		name: "Kimi K2.5",
		attachment: true,
		reasoning: true,
		tool_call: true,
		temperature: true,
		interleaved: { field: "reasoning_content" },
		modalities: { input: ["text", "image"], output: ["text"] },
		limit: { context: 256000, output: 64000 },
		options: { max_tokens: 64000, store: false, parallel_tool_calls: true },
	},
	"workers-ai/@cf/zai-org/glm-4.7-flash": {
		name: "GLM-4.7-Flash",
		attachment: true,
		reasoning: true,
		tool_call: true,
		temperature: true,
		interleaved: { field: "reasoning_content" },
		limit: { context: 131072, output: 64000 },
		options: { max_tokens: 64000, store: false, parallel_tool_calls: true },
	},
	"workers-ai/@cf/nvidia/nemotron-3-120b-a12b": {
		name: "Nemotron 3 Super 120B",
		attachment: false,
		reasoning: true,
		tool_call: true,
		temperature: true,
		interleaved: { field: "reasoning_content" },
		modalities: { input: ["text"], output: ["text"] },
		limit: { context: 256000, output: 64000 },
		options: { max_tokens: 64000, store: false, parallel_tool_calls: false },
	},
};

let activeCatalog: CatalogData = buildCatalogFromGateway(getDefaultGatewayConfig());

export function getCatalog(): CatalogData {
	return activeCatalog;
}

export async function refreshCatalog(forceReload: boolean = false): Promise<CatalogData> {
	const gateway = await getGatewayConfig({ forceReload, fallbackToDefault: true });
	activeCatalog = buildCatalogFromGateway(gateway);
	for (const entry of readOpenCodeChatModels()) {
		if (!gateway.enabledBackends.includes(entry.backend)) continue;
		const route = gateway.routes[entry.backend];
		if (route.blacklist?.includes(entry.model.id) || (route.whitelist && !route.whitelist.includes(entry.model.id))) continue;
		if (activeCatalog.routes.has(entry.model.id)) continue;
		const source = getModels(entry.backend).find((model) => model.id === entry.requestModelId);
		const base = source ? toProviderModelConfig(applyGatewayModelLimit(source, route.models, entry.backend)) : entry.model;
		activeCatalog.models.push({ ...base, id: entry.model.id, name: entry.model.name, cost: entry.model.cost || base.cost });
		activeCatalog.routes.set(entry.model.id, {
			backend: entry.backend,
			api: source?.api || (entry.backend === "anthropic" ? "anthropic-messages" : entry.backend === "google" ? "google-generative-ai" : entry.backend === "openai" ? "openai-responses" : "openai-completions"),
			baseUrl: route.baseUrl, headers: route.headers,
			requestModelId: entry.requestModelId, requestOptions: entry.requestOptions,
			compat: base.compat,
		});
		activeCatalog.counts[entry.backend]++;
	}
	return activeCatalog;
}

export function summarizeCatalog(catalog: CatalogData = activeCatalog): string {
	return `anthropic=${catalog.counts.anthropic}, openai=${catalog.counts.openai}, google=${catalog.counts.google}, xai=${catalog.counts.xai}, workers-ai=${catalog.counts["workers-ai"]}, cf=${catalog.counts.cf}`;
}

function toProviderModelConfig(model: Model<Api>): Extract<ProviderModelConfig, { compat?: unknown }> {
	return {
		id: model.id,
		name: model.name,
		reasoning: model.reasoning,
		input: model.input,
		cost: model.cost,
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		// The gateway accepts top-level effort, but rejects per-message effort and fallbacks.
		compat: model.api === "anthropic-messages"
			? { ...model.compat, supportsMidConvoEffort: false, allowedFallbackModels: undefined }
			: model.compat,
		thinkingLevelMap: model.thinkingLevelMap,
		promptCache: model.promptCache,
	};
}

function applyGatewayModelLimit(model: Model<Api>, gatewayModels: Record<string, GatewayModelConfig>, backend: Backend): Model<Api> {
	const gatewayConfig = gatewayModels[model.id] || gatewayModels[`${backend}/${model.id}`] || gatewayModels[`anthropic/${model.id}`];
	if (!gatewayConfig?.limit) return model;
	return {
		...model,
		contextWindow: gatewayConfig.limit.context || model.contextWindow,
		maxTokens: gatewayConfig.limit.output || model.maxTokens,
	};
}

function buildBuiltInModels(backend: Exclude<Backend, "workers-ai" | "cf">, gatewayModels: Record<string, GatewayModelConfig>): Model<Api>[] {
	const provider = backend === "google" ? "google" : backend;
	const builtIns = getModels(provider as "anthropic" | "openai" | "google" | "xai") as Model<Api>[];

	// OpenCode model entries override metadata; only whitelist/blacklist restrict availability.
	if (backend === "anthropic") {
		return builtIns.map((model) => applyGatewayModelLimit(model, gatewayModels, backend));
	}

	if (backend === "xai") {
		const currentIds = new Set(Object.keys(CURRENT_XAI_MODELS));
		const modelsById = new Map(builtIns.filter((model) => currentIds.has(model.id)).map((model) => [model.id, model]));
		for (const [id, config] of Object.entries(CURRENT_XAI_MODELS)) {
			const existing = modelsById.get(id);
			modelsById.set(id, {
				...(existing || {
					id,
					name: config.name || id,
					provider: "xai",
					baseUrl: DEFAULT_ROUTE_URLS.xai,
					reasoning: config.reasoning !== false,
					input: config.attachment === false ? ["text"] : ["text", "image"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: config.limit?.context || 128000,
					maxTokens: config.limit?.output || 16384,
				}),
				api: "openai-completions",
				cost: config.cost || existing?.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				name: config.name || existing?.name || id,
				contextWindow: config.limit?.context || existing?.contextWindow || 128000,
				maxTokens: config.limit?.output || existing?.maxTokens || 16384,
			});
		}
		return Array.from(modelsById.values());
	}

	if (backend === "openai" && Object.keys(gatewayModels).length > 0) {
		const models = builtIns.map((model) => applyGatewayModelLimit(model, gatewayModels, backend));
		const builtInIds = new Set(models.map((model) => model.id));
		for (const [rawId, config] of Object.entries(gatewayModels)) {
			const id = stripRoutePrefix(rawId, backend);
			if (builtInIds.has(id)) continue;
			models.push({
				id,
				name: config.name || id,
				api: "openai-responses",
				provider: "openai",
				baseUrl: DEFAULT_ROUTE_URLS.openai,
				reasoning: config.reasoning !== false,
				input: config.modalities?.input || (config.attachment === false ? ["text"] : ["text", "image"]),
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: config.limit?.context || (id.includes("-pro") ? 1050000 : 272000),
				maxTokens: config.limit?.output || 128000,
			});
		}
		return models;
	}

	return builtIns.map((model) => applyGatewayModelLimit(model, gatewayModels, backend));
}

function buildWorkersModels(gatewayModels: Record<string, GatewayModelConfig>, baseUrl: string, headers: Record<string, string>) {
	const source = Object.keys(gatewayModels).length > 0 ? gatewayModels : DEFAULT_WORKERS_MODELS;
	const models: ProviderModelConfig[] = [];
	const routes = new Map<string, RouteDescriptor>();

	for (const [fullModelId, config] of Object.entries(source)) {
		const shortId = stripRoutePrefix(fullModelId, "workers-ai");
		models.push({
			id: shortId,
			name: `${fullModelId} (${config.name || shortId})`,
			reasoning: config.reasoning !== false,
			input: config.modalities?.input || (config.attachment ? ["text", "image"] : ["text"]),
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: config.limit?.context || 128000,
			maxTokens: config.limit?.output || Number(config.options?.max_tokens) || 16384,
			compat: {
				supportsStore: false,
				supportsDeveloperRole: false,
				supportsReasoningEffort: false,
				maxTokensField: "max_tokens",
			},
		});
		routes.set(shortId, {
			backend: "workers-ai",
			api: "openai-completions",
			baseUrl,
			headers,
			requestModelId: `workers-ai/${shortId}`,
			compat: {
				supportsStore: false,
				supportsDeveloperRole: false,
				supportsReasoningEffort: false,
				maxTokensField: "max_tokens",
			},
		});
	}

	return { models, routes };
}

function buildCatalogFromGateway(gateway: Awaited<ReturnType<typeof getGatewayConfig>>): CatalogData {
	const models: ProviderModelConfig[] = [];
	const routes = new Map<string, RouteDescriptor>();
	const counts: Record<Backend, number> = {
		anthropic: 0,
		openai: 0,
		google: 0,
		xai: 0,
		"workers-ai": 0,
		cf: 0,
	};

	for (const backend of gateway.enabledBackends) {
		const route = gateway.routes[backend];
		const allowed = (id: string) => {
			const normalized = stripRoutePrefix(id, backend);
			return (!route.whitelist || route.whitelist.some((entry) => stripRoutePrefix(entry, backend) === normalized))
				&& !route.blacklist?.some((entry) => stripRoutePrefix(entry, backend) === normalized);
		};
		if (backend === "workers-ai" || backend === "cf") {
			const workers = buildWorkersModels(route.models, route.baseUrl || DEFAULT_ROUTE_URLS[backend], route.headers);
			const available = workers.models.filter((model) => allowed(model.id));
			models.push(...available);
			for (const model of available) {
				const descriptor = workers.routes.get(model.id);
				if (descriptor) routes.set(model.id, {
					...descriptor, backend,
					requestModelId: backend === "cf" ? model.id : descriptor.requestModelId,
				});
			}
			counts[backend] = available.length;
			continue;
		}

		const builtIns = buildBuiltInModels(backend, route.models).filter((model) => allowed(model.id));
		for (const model of builtIns) {
			models.push(toProviderModelConfig(model));
			routes.set(model.id, {
				backend,
				api: model.api,
				baseUrl: route.baseUrl,
				headers: route.headers,
				compat: model.api === "anthropic-messages"
					? { ...model.compat, supportsMidConvoEffort: false, allowedFallbackModels: undefined }
					: model.compat,
			});
		}
		counts[backend] = builtIns.length;
	}

	return { models, routes, counts };
}

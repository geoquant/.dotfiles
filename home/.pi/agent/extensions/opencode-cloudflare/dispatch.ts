import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type TranscriptContext,
	createAssistantMessageEventStream,
	streamSimpleAnthropic,
	streamSimpleGoogle,
	streamSimpleOpenAICompletions,
	streamSimpleOpenAIResponses,
	type Model,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai/compat";
import { getCatalog, refreshCatalog, type RouteDescriptor } from "./catalog.ts";
import { PROVIDER_ID, TOKEN_ENV_OVERRIDE } from "./constants.ts";
import { resolveGatewayToken } from "./auth.ts";
import { applyGatewayToken, getGatewayConfig } from "./wellknown.ts";

function normalizeAssistantMessage(message: AssistantMessage, visibleModel: Model<Api>): AssistantMessage {
	return {
		...message,
		api: visibleModel.api,
		provider: visibleModel.provider,
		model: visibleModel.id,
	};
}

function normalizeEvent(event: AssistantMessageEvent, visibleModel: Model<Api>): AssistantMessageEvent {
	switch (event.type) {
		case "done":
			return { ...event, message: normalizeAssistantMessage(event.message, visibleModel) };
		case "error":
			return { ...event, error: normalizeAssistantMessage(event.error, visibleModel) };
		default:
			return { ...event, partial: normalizeAssistantMessage(event.partial, visibleModel) };
	}
}

/**
 * Saved replies carry this provider's visible identity (api `opencode-cloudflare`), but the
 * delegated streamer replays history only for messages from its own provider, api and model:
 * from any other it strips thinking and thought signatures, and Gemini then refuses replayed
 * tool calls ("Function call is missing a thought_signature"). Relabel our own replies as the
 * delegated model's so signatures and thinking survive the replay.
 */
function relabelHistoryForDelegate(
	context: TranscriptContext,
	visibleModel: Model<Api>,
	delegatedModel: Model<Api>,
): TranscriptContext {
	return {
		...context,
		messages: context.messages.map((message) =>
			message.role === "assistant" &&
			message.provider === visibleModel.provider &&
			message.api === visibleModel.api &&
			message.model === visibleModel.id
				? { ...message, provider: delegatedModel.provider, api: delegatedModel.api, model: delegatedModel.id }
				: message,
		),
	} as TranscriptContext;
}

function createErrorMessage(model: Model<Api>, error: unknown): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: Date.now(),
	};
}

function buildDelegatedModel(
	visibleModel: Model<Api>,
	route: RouteDescriptor,
	headers: Record<string, string>,
	baseUrl: string,
): Model<Api> {
	return {
		...visibleModel,
		id: route.requestModelId || visibleModel.id,
		api: route.api,
		baseUrl,
		headers,
		compat: route.compat,
	};
}

function buildAnthropicDelegatedModel(model: Model<Api>): Model<Api> {
	return {
		...model,
		provider: "github-copilot",
	};
}

function createDelegatedStream(
	visibleModel: Model<Api>,
	model: Model<Api>,
	route: RouteDescriptor,
	context: TranscriptContext,
	options: SimpleStreamOptions,
	token: string,
): AssistantMessageEventStream {
	switch (route.api) {
		case "anthropic-messages": {
			const anthropicModel = buildAnthropicDelegatedModel(model);
			return streamSimpleAnthropic(anthropicModel as Model<"anthropic-messages">, relabelHistoryForDelegate(context, visibleModel, anthropicModel), options);
		}
		case "openai-responses":
			return streamSimpleOpenAIResponses(model as Model<"openai-responses">, relabelHistoryForDelegate(context, visibleModel, model), options);
		case "google-generative-ai":
			// The Gemini SDK sends apiKey as x-goog-api-key; the gateway accepts the Access token there and as a bearer token.
			return streamSimpleGoogle(model as Model<"google-generative-ai">, relabelHistoryForDelegate(context, visibleModel, model), {
				...options,
				headers: { ...options.headers, Authorization: `Bearer ${token}` },
			});
		case "openai-completions":
			return streamSimpleOpenAICompletions(model as Model<"openai-completions">, relabelHistoryForDelegate(context, visibleModel, model), options);
		default:
			throw new Error(`Unsupported delegated API for ${PROVIDER_ID}: ${route.api}`);
	}
}

async function resolveRoute(model: Model<Api>): Promise<RouteDescriptor> {
	let route = getCatalog().routes.get(model.id);
	if (route) return route;
	const refreshed = await refreshCatalog(true);
	route = refreshed.routes.get(model.id);
	if (!route) {
		throw new Error(`Unknown ${PROVIDER_ID} model: ${model.id}`);
	}
	return route;
}

export function streamOpencodeCloudflare(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();

	(async () => {
		try {
			const route = await resolveRoute(model);
			const token = resolveGatewayToken(options?.apiKey);
			if (!token) {
				throw new Error(
					`No token available for ${PROVIDER_ID}. Run /login ${PROVIDER_ID}, set ${TOKEN_ENV_OVERRIDE}, or run \`opencode auth login https://opencode.cloudflare.dev\`.`,
				);
			}

			const gateway = await getGatewayConfig({ fallbackToDefault: true });
			const latestRoute = gateway.routes[route.backend];
			const delegatedHeaders = applyGatewayToken(latestRoute?.headers || route.headers, gateway.authEnv, token);
			const delegatedModel = buildDelegatedModel(
				model,
				route,
				delegatedHeaders,
				latestRoute?.baseUrl || route.baseUrl,
			);
			const delegatedOptions: SimpleStreamOptions = {
				...options,
				apiKey: token,
				onPayload: async (payload, delegated) => {
					const replacement = await options?.onPayload?.(payload, delegated);
					const resolved = replacement === undefined ? payload : replacement;
					return route.requestOptions && resolved && typeof resolved === "object"
						? { ...resolved, ...route.requestOptions }
						: resolved;
				},
			};

			const innerStream = createDelegatedStream(model, delegatedModel, route, context, delegatedOptions, token);
			for await (const event of innerStream) {
				stream.push(normalizeEvent(event, model));
			}
			stream.end();
		} catch (error) {
			stream.push({
				type: "error",
				reason: "error",
				error: createErrorMessage(model, error),
			});
			stream.end();
		}
	})();

	return stream;
}

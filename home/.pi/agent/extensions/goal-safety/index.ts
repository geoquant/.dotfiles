import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	TaskSpendLedger, TASK_SPEND_LIMIT_USD, goalContinuationDisposition, messageCostUsd, requestCostUpperBound,
	type GoalIdentity, type PricedModel,
} from "./goal-safety-policy.ts";
import { DailySpendLedger, dailyMessageCostUsd, loadDailyLimit, utcDay, type DailyStatus, type Rates } from "./daily-cap.ts";
import { AiMetricsClient } from "../token-pace/remote.ts";

type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue | null {
	return value !== null && typeof value === "object" ? value as RecordValue : null;
}
function textContent(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	return value.map(part => { const p = object(part); return p?.type === "text" && typeof p.text === "string" ? p.text : ""; }).join("\n");
}
function currentGoal(ctx: ExtensionContext): GoalIdentity | null {
	let goal: GoalIdentity | null = null;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== "pi-codex-goal") continue;
		const data = object(entry.data);
		if (data?.kind === "clear") goal = null;
		const next = object(data?.goal);
		if (data?.kind === "set" && typeof next?.goalId === "string" && typeof next.status === "string") goal = { goalId: next.goalId, status: next.status };
		if (data?.kind === "usage" && goal && goal.goalId === data.goalId && typeof data.status === "string") goal.status = data.status;
	}
	return goal;
}

const BUDGET_ENV = "PI_GOAL_BUDGET_ID";
const TASK_ENTRY = "pi-goal-safety-task";
// A child Pi process (subagent) inherits its parent's task budget. Captured once per process,
// before this extension starts setting the variable for its own children.
const globalState = globalThis as { __piTaskBudgetInherited?: string | null };
if (!("__piTaskBudgetInherited" in globalState)) globalState.__piTaskBudgetInherited = process.env[BUDGET_ENV] || null;

/**
 * Caps the spend of a single task at USD 100.
 * Task = an active goal (shared across sessions), otherwise one user prompt plus its automatic follow-ups
 * (compaction continuations, queued extension messages). Child pi processes share the parent's task budget.
 */
export default function taskBudget(pi: ExtensionAPI): void {
	const ledgerDir = join(homedir(), ".pi", "agent", "goal-safety-ledger");
	const ledger = new TaskSpendLedger(ledgerDir);
	const agentDir = getAgentDir();
	const daily = new DailySpendLedger(ledgerDir, () => loadDailyLimit(agentDir));
	const metrics = new AiMetricsClient();
	const inherited = globalState.__piTaskBudgetInherited;
	let taskId = "";
	let request: { taskId: string; id: string } | null = null;
	let discard = false;
	let lastDailyNotice = 0;
	let warnedDay = "";

	/** Real per-Mtok rates for a model; unpriced bridges (cost 0) borrow a priced catalog entry with the same id. */
	const ratesFor = (ctx: ExtensionContext, provider: string | undefined, modelId: string | undefined): Rates | undefined => {
		const priced = (m: { cost?: Rates } | undefined) => !!m?.cost && m.cost.input > 0 && m.cost.output > 0;
		try {
			const models = ctx.modelRegistry.getAll();
			const own = models.find(m => m.provider === provider && m.id === modelId);
			if (priced(own)) return own!.cost;
			const twin = models.find(m => m.id === modelId && priced(m));
			return twin?.cost;
		} catch { return undefined; }
	};
	const pricedModel = (ctx: ExtensionContext): PricedModel | undefined => {
		const model = ctx.model;
		if (!model) return undefined;
		const cost = ratesFor(ctx, model.provider, model.id);
		return cost ? { ...model, cost } : model;
	};

	const pollMetrics = (force = false): Promise<void> | undefined => {
		if (process.env.PI_GOAL_SAFETY_NO_METRICS === "1") return undefined;
		try { if (!daily.claimPoll(new Date(), force)) return undefined; } catch { return undefined; }
		const day = utcDay();
		return metrics.fetchToday(day).then(result => {
			if (utcDay() !== day) return;
			try { daily.applyRemote(result.ok ? { ok: true, totalUsd: result.today?.totalCost } : { ok: false, reason: result.reason }); } catch { /* best effort */ }
		});
	};
	const describeDaily = (s: DailyStatus): string => {
		const remote = s.remoteTotalUsd !== undefined
			? `ai-metrics $${s.remoteTotalUsd.toFixed(2)}${s.remoteFetchedAt ? ` (polled ${Math.round((Date.now() - s.remoteFetchedAt) / 60000)}m ago)` : ""}`
			: s.remoteError ? `ai-metrics unavailable: ${s.remoteError}` : "ai-metrics has no row for today yet";
		const overrides = s.overrides.length ? `\nOverrides: ${s.overrides.map(o => `+$${o.amountUsd} (${o.reason})`).join(", ")}` : "";
		return `Today (UTC ${s.day}): $${s.spentUsd.toFixed(2)} of $${s.limitUsd.toFixed(0)} daily cap\nLocal Pi spend $${s.localSpentUsd.toFixed(2)} · ${remote}${overrides}`;
	};

	const identity = (ctx: ExtensionContext): string => {
		if (inherited) return inherited;
		const goal = currentGoal(ctx);
		return goal?.status === "active" ? `goal-${goal.goalId}` : taskId;
	};
	const notify = (ctx: ExtensionContext, message: string, level: "warning" | "error"): void => {
		if (ctx.hasUI) ctx.ui.notify(message, level);
	};
	const stop = (ctx: ExtensionContext, id: string, reason: string): void => {
		ctx.abort();
		pi.appendEntry("pi-goal-safety", { kind: "stop", taskId: id, reason });
		const goal = currentGoal(ctx);
		if (goal && `goal-${goal.goalId}` === id) {
			const entry = [...ctx.sessionManager.getBranch()].reverse().find(e => e.type === "custom" && e.customType === "pi-codex-goal" && object(e.data)?.kind === "set");
			const saved = entry?.type === "custom" ? object(object(entry.data)?.goal) : null;
			const now = Math.floor(Date.now() / 1000);
			if (saved) pi.appendEntry("pi-codex-goal", { version: 1, kind: "set", source: "runtime", goal: { ...saved, status: "blocked", blockedReason: reason, updatedAt: now }, at: now });
		}
		notify(ctx, `Task stopped: ${reason}. Send a new prompt to start a new task.`, "error");
	};
	const startTask = (ctx: ExtensionContext): void => {
		taskId = `task-${ctx.sessionManager.getSessionId()}-${randomUUID().slice(0, 8)}`;
		pi.appendEntry(TASK_ENTRY, { taskId });
	};

	pi.on("session_start", (_event, ctx) => {
		taskId = `task-${ctx.sessionManager.getSessionId()}`;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === TASK_ENTRY) {
				const id = object(entry.data)?.taskId;
				if (typeof id === "string") taskId = id;
			}
		}
	});

	pi.on("input", (event, ctx) => {
		if (goalContinuationDisposition(event.text, currentGoal(ctx)) === "discard") return { action: "handled" };
		// A prompt the user typed starts a new task; extension-sent messages continue the current one.
		if (event.source !== "extension") { startTask(ctx); return undefined; }
		try {
			const record = ledger.read(identity(ctx));
			if (record.stoppedReason) return { action: "handled" };
		} catch { /* admission will recheck */ }
		return undefined;
	});

	pi.on("before_agent_start", (event, ctx) => {
		discard = goalContinuationDisposition(event.prompt, currentGoal(ctx)) === "discard";
		if (discard) ctx.abort();
	});
	pi.on("context", (event, ctx) => {
		// Last-moment check for goal continuations queued before the goal was paused.
		for (const message of [...event.messages].reverse()) {
			if (message.role === "assistant" || message.role === "toolResult") continue;
			if (goalContinuationDisposition(textContent(object(message)?.content), currentGoal(ctx)) === "discard") { discard = true; ctx.abort(); }
			break;
		}
	});

	const admit = (ctx: ExtensionContext): void => {
		if (discard) { ctx.abort(); return; }
		if (request !== null) return;
		const id = identity(ctx);
		try {
			const estimate = requestCostUpperBound(pricedModel(ctx), ctx.getContextUsage()?.tokens);
			void pollMetrics();
			const refusal = daily.admit(estimate);
			if (refusal) {
				// Not a task stop: nothing is persisted, so the cap lifts at the UTC day boundary or on override.
				ctx.abort();
				if (Date.now() - lastDailyNotice > 60_000) {
					lastDailyNotice = Date.now();
					pi.appendEntry("pi-goal-safety", { kind: "daily-cap", reason: refusal });
					notify(ctx, `Request refused: ${refusal}. A new prompt won't lift it; it resets at 00:00 UTC, or run /budget override <usd> <reason>.`, "error");
				}
				return;
			}
			const requestId = randomUUID();
			if (!ledger.reserve(id, requestId, estimate)) {
				stop(ctx, id, ledger.read(id).stoppedReason ?? `USD ${TASK_SPEND_LIMIT_USD} task budget reached`);
				return;
			}
			request = { taskId: id, id: requestId };
		} catch (error) {
			// Ledger unreadable: refuse this request only; never persist a stop for a tooling fault.
			ctx.abort();
			notify(ctx, `Task budget check failed, request cancelled: ${error instanceof Error ? error.message : String(error)}`, "error");
		}
	};
	pi.on("turn_start", (_event, ctx) => admit(ctx));
	pi.on("before_provider_request", (_event, ctx) => admit(ctx));

	pi.on("message_end", (event, ctx) => {
		if (event.message.role !== "assistant") return;
		// Every assistant message counts toward the day, whether or not a task reservation was taken.
		try {
			const message = event.message;
			const cost = dailyMessageCostUsd(message.usage, ratesFor(ctx, message.provider, message.model));
			const status = daily.charge(`${ctx.sessionManager.getSessionId()}:${message.timestamp}`, cost, new Date(message.timestamp || Date.now()));
			if (status.spentUsd >= status.limitUsd * 0.8 && warnedDay !== status.day && status.spentUsd < status.limitUsd) {
				warnedDay = status.day;
				notify(ctx, `Daily spend at $${status.spentUsd.toFixed(0)} of $${status.limitUsd.toFixed(0)} (UTC day). Requests stop at the cap.`, "warning");
			}
		} catch (error) {
			notify(ctx, `Daily cap could not record spend: ${error instanceof Error ? error.message : String(error)}`, "warning");
		}
		const pending = request;
		request = null;
		if (!pending) return;
		try {
			ledger.charge(pending.taskId, `${ctx.sessionManager.getSessionId()}:${event.message.timestamp}`, messageCostUsd(event.message.usage), pending.id);
			const record = ledger.read(pending.taskId);
			if (record.stoppedReason) stop(ctx, pending.taskId, record.stoppedReason);
		} catch (error) {
			notify(ctx, `Task budget could not record spend: ${error instanceof Error ? error.message : String(error)}`, "warning");
		}
	});

	pi.on("tool_call", (_event, ctx) => {
		if (discard) { ctx.abort(); return { block: true, reason: "Stale goal continuation cancelled", terminate: true }; }
		// Subagents and other child pi processes inherit the env and charge the same task.
		process.env[BUDGET_ENV] = identity(ctx);
		return undefined;
	});

	pi.registerCommand("budget", {
		description: "Show today's spend against the daily cap; `/budget override <usd> <reason>` raises today's cap",
		handler: async (args, ctx) => {
			const [verb, amount, ...rest] = args.trim().split(/\s+/);
			try {
				if (verb === "override") {
					const status = daily.override(Number(amount), rest.join(" "));
					pi.appendEntry("pi-goal-safety", { kind: "daily-override", amountUsd: Number(amount), reason: rest.join(" ") });
					ctx.ui.notify(`Daily cap raised for today.\n${describeDaily(status)}`, "warning");
					return;
				}
				if (verb && verb !== "refresh") { ctx.ui.notify("Usage: /budget | /budget refresh | /budget override <usd> <reason>", "error"); return; }
				await pollMetrics(true);
				ctx.ui.notify(describeDaily(daily.read()), "info");
			} catch (error) {
				ctx.ui.notify(`/budget: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});

	pi.on("agent_end", () => {
		if (request) { try { ledger.release(request.taskId, request.id); } catch { /* best effort */ } request = null; }
		discard = false;
		if (!inherited) delete process.env[BUDGET_ENV];
	});
}

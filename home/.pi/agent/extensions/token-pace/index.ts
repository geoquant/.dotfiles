/**
 * token-pace: a one-line spend pace widget below the editor.
 *
 * Shows today's (UTC) AI spend against a daily goal and the company email
 * thresholds. Spend comes from ai-metrics.cfdata.org, topped up with local
 * session spend between syncs; when ai-metrics is unreachable it falls back
 * to local logs and marks the figure with `~`. Lives in its own row
 * (belowEditor) so the built-in footer keeps its space.
 *
 * Config: <agentDir>/token-pace.json. `/pace` toggles and prints details.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { dayFraction, SpendLedger, utcDateKey } from "./ledger.ts";
import { ansiStyle, computePace, DEFAULT_PACE_CONFIG, PALETTES, renderPaceLine, type PaceConfig } from "./pace.ts";
import { AiMetricsClient, BlendedSpend } from "./remote.ts";

const WIDGET = "token-pace";
/** Repaint cadence; picks up local spend from parallel sessions. */
const REFRESH_MS = 30_000;
/** ai-metrics poll cadence. Its per-user sync lags, so faster polling buys nothing. */
const REMOTE_MS = 5 * 60_000;

function loadConfig(agentDir: string): PaceConfig {
	try {
		const raw = JSON.parse(readFileSync(join(agentDir, "token-pace.json"), "utf8")) as Partial<PaceConfig>;
		const thresholds = Array.isArray(raw.thresholds) && raw.thresholds.length === 2 ? raw.thresholds as [number, number] : DEFAULT_PACE_CONFIG.thresholds;
		const palette = raw.palette && raw.palette in PALETTES ? raw.palette : DEFAULT_PACE_CONFIG.palette;
		const target = typeof raw.target === "number" && raw.target > 0 ? raw.target : DEFAULT_PACE_CONFIG.target;
		return { target, thresholds, palette };
	} catch {
		return DEFAULT_PACE_CONFIG;
	}
}

export default function registerTokenPace(pi: ExtensionAPI): void {
	const agentDir = getAgentDir();
	const sessionsDir = process.env.PI_CODING_AGENT_SESSION_DIR || join(agentDir, "sessions");
	const ledger = new SpendLedger(sessionsDir);
	const remote = new AiMetricsClient();
	const blended = new BlendedSpend();
	const colorEnabled = process.env.NO_COLOR === undefined && process.env.TERM !== "dumb";
	let config = loadConfig(agentDir);
	let enabled = true;
	let repaintTimer: ReturnType<typeof setInterval> | undefined;
	let remoteTimer: ReturnType<typeof setInterval> | undefined;
	let polling = false;
	let requestRender: (() => void) | undefined;

	const current = (now = new Date()) => {
		const key = utcDateKey(now);
		const local = ledger.refresh(now);
		return { key, local, ...blended.value(key, local.total) };
	};

	const pollRemote = async () => {
		if (polling) return;
		polling = true;
		try {
			const now = new Date();
			const key = utcDateKey(now);
			const result = await remote.fetchToday(key);
			blended.applyRemote(result, key, ledger.refresh(now).total);
			requestRender?.();
		} finally {
			polling = false;
		}
	};

	const mount = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		ctx.ui.setWidget(WIDGET, (tui) => {
			requestRender = () => tui.requestRender();
			return {
				invalidate() {},
				render(width: number): string[] {
					const now = new Date();
					const { total, source } = current(now);
					const { elapsed, minutesLeft } = dayFraction(now);
					const snapshot = computePace(total, elapsed, config);
					const line = renderPaceLine({ snapshot, config, width, minutesLeft, estimated: source === "local" }, ansiStyle(colorEnabled));
					return [truncateToWidth(line, width)];
				},
				dispose() { requestRender = undefined; },
			};
		}, { placement: "belowEditor" });
		stopTimers();
		repaintTimer = setInterval(() => requestRender?.(), REFRESH_MS);
		remoteTimer = setInterval(() => void pollRemote(), REMOTE_MS);
		repaintTimer.unref?.();
		remoteTimer.unref?.();
		void pollRemote();
	};

	const stopTimers = () => {
		clearInterval(repaintTimer);
		clearInterval(remoteTimer);
		repaintTimer = remoteTimer = undefined;
	};

	const unmount = (ctx: ExtensionContext) => {
		stopTimers();
		if (ctx.hasUI) ctx.ui.setWidget(WIDGET, undefined);
	};

	pi.on("session_start", (_event, ctx) => { if (enabled) mount(ctx); });
	pi.on("message_end", () => requestRender?.());
	pi.on("session_shutdown", (_event, ctx) => unmount(ctx));

	pi.registerCommand("pace", {
		description: "Toggle the spend pace widget and show today's numbers (UTC day, from ai-metrics)",
		handler: async (args, ctx) => {
			const arg = args.trim();
			if (arg === "reload") config = loadConfig(agentDir);
			else if (arg === "off" || (arg === "" && enabled)) { enabled = false; unmount(ctx); ctx.ui.notify("token-pace hidden", "info"); return; }
			enabled = true;
			mount(ctx);
			await pollRemote();
			const now = new Date();
			const { total, local } = current(now);
			const s = computePace(total, dayFraction(now).elapsed, config);
			const status = blended.status();
			const remoteToday = blended.remoteToday();
			const remoteText = !status?.ok
				? `ai-metrics unavailable (${status?.reason ?? "not polled"}), local only`
				: remoteToday === undefined
					? "ai-metrics has not synced today yet, local only"
					: `ai-metrics $${remoteToday.toFixed(2)} + local since sync`;
			const proj = s.projected !== undefined ? ` · projected $${s.projected.toFixed(0)}` : "";
			ctx.ui.notify(
				`Today (UTC) $${total.toFixed(2)} of $${config.target} · pace ${s.pace.toFixed(2)}× · ${s.label}${proj}\n` +
				`Source: ${remoteText} · local logs $${local.total.toFixed(2)}`,
				"info",
			);
		},
	});
}

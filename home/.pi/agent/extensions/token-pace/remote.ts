/**
 * Today's spend from ai-metrics.cfdata.org, the source behind the company AI
 * usage emails. Authenticates with a `cloudflared access` app token. When the
 * app token is missing or expired it runs `cloudflared access login` in the
 * background, which mints a new one silently while the Access org session is
 * valid. Attempts are rate-limited across all Pi sessions through a stamp file,
 * so an expired org session opens at most one browser login per backoff
 * period. Until a token exists the caller falls back to local session logs.
 */
import { execFile, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const APP = "https://ai-metrics.cfdata.org";

export interface RemoteDay {
	/** UTC date, YYYY-MM-DD. */
	date: string;
	totalCost: number;
	messagesSent: number;
}

export type RemoteResult =
	| { ok: true; today: RemoteDay | undefined; fetchedAt: number }
	| { ok: false; reason: string; fetchedAt: number };

/** Shared by every Pi session so parallel sessions don't each start a login. */
const LOGIN_STAMP = join(tmpdir(), "pi-token-pace-login.json");
/** Minimum gap between login attempts across all sessions. */
const LOGIN_BACKOFF_MS = 30 * 60_000;
/** A silent mint finishes in seconds; longer means it's waiting on a browser. */
const LOGIN_TIMEOUT_MS = 90_000;

function readToken(): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile("cloudflared", ["access", "token", `-app=${APP}`], { timeout: 10_000 }, (error, stdout) => {
			const token = stdout.trim();
			resolve(error || !token || token.includes(" ") ? undefined : token);
		});
	});
}

function claimLoginAttempt(now: number): boolean {
	try {
		const last = (JSON.parse(readFileSync(LOGIN_STAMP, "utf8")) as { at?: number }).at ?? 0;
		if (now - last < LOGIN_BACKOFF_MS) return false;
	} catch { /* no stamp yet */ }
	try { writeFileSync(LOGIN_STAMP, JSON.stringify({ at: now })); } catch { /* best effort */ }
	return true;
}

/** Run `cloudflared access login`; resolves when it exits or times out. */
function login(): Promise<void> {
	return new Promise((resolve) => {
		const child = spawn("cloudflared", ["access", "login", "--quiet", "--auto-close", APP], { stdio: "ignore" });
		const timer = setTimeout(() => { child.kill(); resolve(); }, LOGIN_TIMEOUT_MS);
		const done = () => { clearTimeout(timer); resolve(); };
		child.once("exit", done);
		child.once("error", done);
	});
}

let loginInFlight: Promise<void> | undefined;

async function accessToken(forceRefresh = false): Promise<string> {
	if (!forceRefresh) {
		const token = await readToken();
		if (token) return token;
	}
	if (!loginInFlight && claimLoginAttempt(Date.now())) {
		loginInFlight = login().finally(() => { loginInFlight = undefined; });
	}
	if (loginInFlight) await loginInFlight;
	const token = await readToken();
	if (!token) throw new Error("no ai-metrics Access token; automatic login didn't finish (retries every 30 min, or run: cloudflared access login https://ai-metrics.cfdata.org)");
	return token;
}

class AccessRejected extends Error {}

async function getJson<T>(path: string, token: string): Promise<T> {
	const response = await fetch(`${APP}${path}`, {
		headers: { "cf-access-token": token, accept: "application/json" },
		redirect: "manual",
		signal: AbortSignal.timeout(15_000),
	});
	// Access redirects to its login page when the token is expired or revoked.
	if ((response.status >= 300 && response.status < 400) || response.status === 401 || response.status === 403) throw new AccessRejected(`ai-metrics ${path} returned ${response.status}`);
	if (response.status !== 200) throw new Error(`ai-metrics ${path} returned ${response.status}`);
	return await response.json() as T;
}

export class AiMetricsClient {
	private userId: number | undefined;

	/** Fetch today's (UTC) spend for the signed-in user. Resolves, never rejects. */
	async fetchToday(todayKey: string): Promise<RemoteResult> {
		const fetchedAt = Date.now();
		try {
			try {
				return await this.fetchWith(await accessToken(), todayKey, fetchedAt);
			} catch (error) {
				// A cached token Access no longer accepts: mint a new one and retry once.
				if (!(error instanceof AccessRejected)) throw error;
				return await this.fetchWith(await accessToken(true), todayKey, fetchedAt);
			}
		} catch (error) {
			return { ok: false, reason: error instanceof Error ? error.message : String(error), fetchedAt };
		}
	}

	private async fetchWith(token: string, todayKey: string, fetchedAt: number): Promise<RemoteResult> {
		if (this.userId === undefined) {
			const me = await getJson<{ userId?: number }>("/api/me", token);
			if (typeof me.userId !== "number") throw new Error("ai-metrics /api/me has no userId");
			this.userId = me.userId;
		}
		const detail = await getJson<{ dailyActivity?: RemoteDay[] }>(`/api/users/${this.userId}/detail`, token);
		const today = detail.dailyActivity?.find((day) => day.date === todayKey);
		return { ok: true, today, fetchedAt };
	}
}

/**
 * Combines ai-metrics (complete but lagging) with local logs (instant but
 * missing subagent and print-mode calls).
 *
 * shown = remote today + local spend since the remote value last changed.
 * When the remote value changes it has absorbed earlier local spend, so the
 * local baseline resets. Without any remote value the local total is shown.
 */
export class BlendedSpend {
	private day = "";
	private remoteTotal: number | undefined;
	private localAtRemoteChange = 0;
	private lastRemote: RemoteResult | undefined;

	/** Record a remote poll; `localNow` is the local total at the same moment. */
	applyRemote(result: RemoteResult, todayKey: string, localNow: number): void {
		this.rollDay(todayKey);
		this.lastRemote = result;
		// No row for today means ai-metrics has not synced today yet, not $0 spent.
		if (!result.ok || !result.today) return;
		const total = result.today.totalCost;
		if (total !== this.remoteTotal) {
			this.remoteTotal = total;
			this.localAtRemoteChange = localNow;
		}
	}

	value(todayKey: string, localNow: number): { total: number; source: "blended" | "local" } {
		this.rollDay(todayKey);
		if (this.remoteTotal === undefined) return { total: localNow, source: "local" };
		return { total: this.remoteTotal + Math.max(0, localNow - this.localAtRemoteChange), source: "blended" };
	}

	status(): RemoteResult | undefined {
		return this.lastRemote;
	}

	remoteToday(): number | undefined {
		return this.remoteTotal;
	}

	private rollDay(todayKey: string): void {
		if (todayKey === this.day) return;
		this.day = todayKey;
		this.remoteTotal = undefined;
		this.localAtRemoteChange = 0;
	}
}

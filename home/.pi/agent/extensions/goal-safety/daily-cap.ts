/**
 * Daily spend cap shared by every Pi process on this machine.
 *
 * Today's spend (UTC day, matching ai-metrics and the company emails) is the larger of:
 *   - local: every assistant message any Pi process charged today, and
 *   - blended: ai-metrics' total for today + local spend since that total last changed.
 * ai-metrics also sees non-Pi spend (Claude Code) but lags; local is instant but Pi-only.
 *
 * Once spend reaches the limit, every provider request is refused until the UTC day rolls
 * over or `/budget override <usd> <reason>` raises today's limit. A new prompt does not lift it.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FALLBACK_RATES_PER_MTOK, type UsageLike } from "./goal-safety-policy.ts";

export const DEFAULT_DAILY_LIMIT_USD = 300;
/** ai-metrics poll interval shared across all processes. */
export const REMOTE_POLL_MS = 5 * 60_000;

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3_000;

export interface DailyOverride { amountUsd: number; reason: string; at: string }

export interface DailyRecord {
	day: string;
	localSpentUsd: number;
	chargedMessages: Record<string, true>;
	/** ai-metrics total for today, once it has a row for today. */
	remoteTotalUsd?: number;
	/** localSpentUsd when remoteTotalUsd last changed; spend after it is not yet in ai-metrics. */
	localAtRemoteChange: number;
	remoteFetchedAt?: number;
	remoteError?: string;
	/** Last time any process started an ai-metrics poll, so processes don't all poll at once. */
	pollClaimedAt?: number;
	overrides: DailyOverride[];
}

export interface DailyStatus {
	day: string;
	spentUsd: number;
	limitUsd: number;
	baseLimitUsd: number;
	localSpentUsd: number;
	remoteTotalUsd?: number;
	remoteFetchedAt?: number;
	remoteError?: string;
	overrides: DailyOverride[];
}

export interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }

export function utcDay(now: Date = new Date()): string { return now.toISOString().slice(0, 10); }

function nonnegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The model's reported cost when present, else tokens × the given rates (real catalog rates when known). */
export function dailyMessageCostUsd(usage: UsageLike | undefined, rates: Rates | undefined): number {
	const reported = usage?.cost?.total;
	if (nonnegative(reported) && reported > 0) return reported;
	const r = rates ?? FALLBACK_RATES_PER_MTOK;
	const n = (value: unknown) => (nonnegative(value) ? value : 0);
	return (n(usage?.input) * r.input + n(usage?.output) * r.output + n(usage?.cacheRead) * r.cacheRead + n(usage?.cacheWrite) * r.cacheWrite) / 1_000_000;
}

export function spentUsd(record: DailyRecord): number {
	const blended = record.remoteTotalUsd === undefined
		? 0
		: record.remoteTotalUsd + Math.max(0, record.localSpentUsd - record.localAtRemoteChange);
	return Math.max(record.localSpentUsd, blended);
}

function emptyRecord(day: string): DailyRecord {
	return { day, localSpentUsd: 0, chargedMessages: {}, localAtRemoteChange: 0, overrides: [] };
}

function parseRecord(value: unknown, day: string): DailyRecord {
	if (!value || typeof value !== "object") throw new Error("Daily cap: invalid ledger");
	const r = value as Record<string, unknown>;
	if (r.day !== day || !nonnegative(r.localSpentUsd) || !nonnegative(r.localAtRemoteChange) || !r.chargedMessages || typeof r.chargedMessages !== "object" || !Array.isArray(r.overrides)) {
		throw new Error("Daily cap: corrupt ledger");
	}
	const overrides = r.overrides.filter((o): o is DailyOverride => !!o && typeof o === "object" && nonnegative((o as DailyOverride).amountUsd) && typeof (o as DailyOverride).reason === "string");
	return {
		day,
		localSpentUsd: r.localSpentUsd,
		chargedMessages: r.chargedMessages as Record<string, true>,
		remoteTotalUsd: nonnegative(r.remoteTotalUsd) ? r.remoteTotalUsd : undefined,
		localAtRemoteChange: r.localAtRemoteChange,
		remoteFetchedAt: nonnegative(r.remoteFetchedAt) ? r.remoteFetchedAt : undefined,
		remoteError: typeof r.remoteError === "string" ? r.remoteError : undefined,
		pollClaimedAt: nonnegative(r.pollClaimedAt) ? r.pollClaimedAt : undefined,
		overrides,
	};
}

function sleep(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function acquire(lock: string): void {
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try { mkdirSync(lock, { mode: 0o700 }); return; }
		catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
			try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
			if (Date.now() > deadline) throw new Error("Daily cap: ledger lock busy");
			sleep(20);
		}
	}
}

/** Reads the configured daily limit from `<agentDir>/goal-safety.json` ({ "dailyLimitUsd": 300 }). */
export function loadDailyLimit(agentDir: string): number {
	try {
		const raw = JSON.parse(readFileSync(join(agentDir, "goal-safety.json"), "utf8")) as { dailyLimitUsd?: unknown };
		if (typeof raw.dailyLimitUsd === "number" && raw.dailyLimitUsd > 0) return raw.dailyLimitUsd;
	} catch { /* default */ }
	return DEFAULT_DAILY_LIMIT_USD;
}

export class DailySpendLedger {
	constructor(private readonly directory: string, private readonly baseLimitUsd: () => number) {}

	private transaction<T>(day: string, operation: (record: DailyRecord) => T): T {
		mkdirSync(this.directory, { recursive: true, mode: 0o700 });
		const file = join(this.directory, `daily-${day}.json`);
		const lock = `${file}.lock`;
		acquire(lock);
		try {
			let record: DailyRecord;
			try { record = parseRecord(JSON.parse(readFileSync(file, "utf8")), day); }
			catch (error) {
				if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
				record = emptyRecord(day);
			}
			const result = operation(record);
			const temporary = `${file}.${process.pid}.tmp`;
			writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
			renameSync(temporary, file);
			return result;
		} finally { rmSync(lock, { recursive: true, force: true }); }
	}

	private status(record: DailyRecord): DailyStatus {
		const baseLimitUsd = this.baseLimitUsd();
		return {
			day: record.day,
			spentUsd: spentUsd(record),
			limitUsd: baseLimitUsd + record.overrides.reduce((sum, o) => sum + o.amountUsd, 0),
			baseLimitUsd,
			localSpentUsd: record.localSpentUsd,
			remoteTotalUsd: record.remoteTotalUsd,
			remoteFetchedAt: record.remoteFetchedAt,
			remoteError: record.remoteError,
			overrides: [...record.overrides],
		};
	}

	read(now: Date = new Date()): DailyStatus { return this.transaction(utcDay(now), record => this.status(record)); }

	/** Refusal reason when spend + this request's worst case would cross today's limit, else undefined. */
	admit(upperBoundUsd: number, now: Date = new Date()): string | undefined {
		const s = this.read(now);
		if (s.spentUsd >= s.limitUsd) return `daily spend cap reached: $${s.spentUsd.toFixed(2)} of $${s.limitUsd.toFixed(0)} today (UTC)`;
		if (s.spentUsd + upperBoundUsd > s.limitUsd) return `daily spend cap: $${s.spentUsd.toFixed(2)} of $${s.limitUsd.toFixed(0)} spent today (UTC) and the next request could cost up to $${upperBoundUsd.toFixed(2)}`;
		return undefined;
	}

	/** Records one assistant message's cost. Idempotent per message ID; charged to the day it was sent. */
	charge(messageId: string, costUsd: number, at: Date = new Date()): DailyStatus {
		return this.transaction(utcDay(at), record => {
			if (!record.chargedMessages[messageId] && nonnegative(costUsd)) {
				record.localSpentUsd += costUsd;
				record.chargedMessages[messageId] = true;
			}
			return this.status(record);
		});
	}

	/** True when this process should poll ai-metrics now; claims the poll so others wait. */
	claimPoll(now: Date = new Date(), force = false): boolean {
		return this.transaction(utcDay(now), record => {
			const last = Math.max(record.pollClaimedAt ?? 0, record.remoteFetchedAt ?? 0);
			if (!force && now.getTime() - last < REMOTE_POLL_MS) return false;
			record.pollClaimedAt = now.getTime();
			return true;
		});
	}

	/** Applies an ai-metrics result. `totalUsd` undefined means no row for today yet (not $0). */
	applyRemote(result: { ok: true; totalUsd: number | undefined } | { ok: false; reason: string }, now: Date = new Date()): DailyStatus {
		return this.transaction(utcDay(now), record => {
			record.remoteFetchedAt = now.getTime();
			if (!result.ok) { record.remoteError = result.reason; return this.status(record); }
			record.remoteError = undefined;
			if (result.totalUsd !== undefined && result.totalUsd !== record.remoteTotalUsd) {
				record.remoteTotalUsd = result.totalUsd;
				record.localAtRemoteChange = record.localSpentUsd;
			}
			return this.status(record);
		});
	}

	override(amountUsd: number, reason: string, now: Date = new Date()): DailyStatus {
		if (!(amountUsd > 0) || !Number.isFinite(amountUsd)) throw new Error("override amount must be a positive number of USD");
		if (!reason.trim()) throw new Error("override needs a reason");
		return this.transaction(utcDay(now), record => {
			record.overrides.push({ amountUsd, reason: reason.trim(), at: now.toISOString() });
			return this.status(record);
		});
	}
}

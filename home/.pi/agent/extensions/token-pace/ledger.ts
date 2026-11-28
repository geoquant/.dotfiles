/**
 * Today's spend across every Pi session in one agent dir.
 *
 * Reads assistant `usage.cost.total` from session JSONL files incrementally:
 * each file is tailed from its last byte offset, so a refresh only parses new
 * lines. Only files touched since the start of the day are considered.
 */
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

interface FileCursor {
	offset: number;
	/** Partial trailing line carried to the next read. */
	remainder: string;
}

export interface DailySpend {
	/** USD with provider-reported or catalog-priced cost. */
	total: number;
	/** Assistant messages that reported usage but zero cost (e.g. subscription bridges). */
	unpricedMessages: number;
}

export class SpendLedger {
	private readonly cursors = new Map<string, FileCursor>();
	private dayStart = 0;
	private spend: DailySpend = { total: 0, unpricedMessages: 0 };

	private readonly sessionsDir: string;

	constructor(sessionsDir: string) {
		this.sessionsDir = sessionsDir;
	}

	/** Refresh and return today's spend; resets when the day boundary passes. */
	refresh(now: Date = new Date()): DailySpend {
		const start = startOfDay(now).getTime();
		if (start !== this.dayStart) {
			this.dayStart = start;
			this.cursors.clear();
			this.spend = { total: 0, unpricedMessages: 0 };
		}
		for (const file of this.sessionFiles(start)) this.readNew(file, start);
		return { ...this.spend };
	}

	private sessionFiles(since: number): string[] {
		const files: string[] = [];
		let dirs: string[];
		try { dirs = readdirSync(this.sessionsDir); } catch { return files; }
		for (const dir of dirs) {
			const full = join(this.sessionsDir, dir);
			let names: string[];
			try { names = readdirSync(full); } catch { continue; }
			for (const name of names) {
				if (!name.endsWith(".jsonl")) continue;
				const path = join(full, name);
				try { if (statSync(path).mtimeMs >= since) files.push(path); } catch { /* removed mid-scan */ }
			}
		}
		return files;
	}

	private readNew(path: string, dayStart: number): void {
		const cursor = this.cursors.get(path) ?? { offset: 0, remainder: "" };
		let size: number;
		try { size = statSync(path).size; } catch { return; }
		if (size < cursor.offset) { cursor.offset = 0; cursor.remainder = ""; } // truncated or rewritten
		if (size === cursor.offset) { this.cursors.set(path, cursor); return; }

		const length = size - cursor.offset;
		const buffer = Buffer.alloc(length);
		const fd = openSync(path, "r");
		try { readSync(fd, buffer, 0, length, cursor.offset); } finally { closeSync(fd); }
		cursor.offset = size;

		const lines = (cursor.remainder + buffer.toString("utf8")).split("\n");
		cursor.remainder = lines.pop() ?? "";
		for (const line of lines) this.consume(line, dayStart);
		this.cursors.set(path, cursor);
	}

	private consume(line: string, dayStart: number): void {
		if (!line.includes('"usage"')) return;
		let entry: { timestamp?: string; message?: { role?: string; usage?: { totalTokens?: number; cost?: { total?: number } } } };
		try { entry = JSON.parse(line); } catch { return; }
		const message = entry.message;
		if (message?.role !== "assistant" || !message.usage) return;
		const ts = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
		if (!(ts >= dayStart)) return;
		const cost = message.usage.cost?.total ?? 0;
		if (cost > 0) this.spend.total += cost;
		else if ((message.usage.totalTokens ?? 0) > 0) this.spend.unpricedMessages += 1;
	}
}

/** Days are UTC, matching ai-metrics and the company usage emails (5pm MST reset). */
export function startOfDay(now: Date): Date {
	const d = new Date(now);
	d.setUTCHours(0, 0, 0, 0);
	return d;
}

export function utcDateKey(now: Date): string {
	return now.toISOString().slice(0, 10);
}

export function dayFraction(now: Date): { elapsed: number; minutesLeft: number } {
	const start = startOfDay(now).getTime();
	const end = start + 24 * 60 * 60 * 1000;
	const elapsed = (now.getTime() - start) / (end - start);
	return { elapsed, minutesLeft: Math.max(0, Math.ceil((end - now.getTime()) / 60000)) };
}

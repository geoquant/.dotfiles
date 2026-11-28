import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SpendLedger, startOfDay } from "../token-pace/ledger.ts";
import { BlendedSpend } from "../token-pace/remote.ts";
import { computePace, DEFAULT_PACE_CONFIG, PLAIN_STYLE, renderPaceLine } from "../token-pace/pace.ts";

const cfg = DEFAULT_PACE_CONFIG; // $250 target, $300/$500 thresholds

test("an even burn toward the target reads as on pace", () => {
	const s = computePace(125, 0.5, cfg);
	assert.equal(s.state, "on");
	assert.equal(s.pace, 1);
	assert.equal(s.projected, 250);
});

test("spending well below pace reads as idle, not alarming", () => {
	assert.equal(computePace(20, 0.5, cfg).state, "idle");
	assert.equal(computePace(80, 0.5, cfg).state, "under");
});

test("projection past the manager threshold warns before crossing $300", () => {
	const s = computePace(200, 0.35, cfg);
	assert.equal(s.state, "hot");
	assert.match(s.label, /\$500/);
});

test("crossing the email thresholds is labelled by who gets emailed", () => {
	assert.match(computePace(320, 0.9, cfg).label, /past \$300 · emailed/);
	assert.match(computePace(520, 0.9, cfg).label, /manager emailed/);
});

test("the first half hour shows no pace so one big turn does not spike it", () => {
	const s = computePace(15, 0.01, cfg);
	assert.equal(s.state, "early");
	assert.equal(s.projected, undefined);
});

test("narrow widths drop the bar but keep the dollar figure and pace", () => {
	const input = { snapshot: computePace(125, 0.5, cfg), config: cfg, minutesLeft: 720 };
	const wide = renderPaceLine({ ...input, width: 120 }, PLAIN_STYLE);
	const narrow = renderPaceLine({ ...input, width: 20 }, PLAIN_STYLE);
	assert.match(wide, /┊.*┃/);
	assert.equal(narrow, "$125/$250 1.00×");
});

test("the ledger sums today's assistant cost, tails appended lines, and ignores yesterday", () => {
	const root = mkdtempSync(join(tmpdir(), "token-pace-"));
	mkdirSync(join(root, "proj"));
	const file = join(root, "proj", "s.jsonl");
	const now = new Date("2026-11-17T15:00:00Z");
	const line = (iso: string, total: number, tokens = 100) =>
		JSON.stringify({ timestamp: iso, message: { role: "assistant", usage: { totalTokens: tokens, cost: { total } } } }) + "\n";
	writeFileSync(file, line("2026-11-16T23:00:00Z", 99) + line("2026-11-17T09:00:00Z", 1.5));

	const ledger = new SpendLedger(root);
	assert.deepEqual(ledger.refresh(now), { total: 1.5, unpricedMessages: 0 });

	appendFileSync(file, line("2026-11-17T10:00:00Z", 2) + line("2026-11-17T11:00:00Z", 0));
	assert.deepEqual(ledger.refresh(now), { total: 3.5, unpricedMessages: 1 });
});

test("the day resets at UTC midnight like the company usage emails", () => {
	// 5pm in Arizona (UTC-7) is already the next UTC day.
	assert.equal(startOfDay(new Date("2026-11-17T17:30:00-07:00")).toISOString(), "2026-11-18T00:00:00.000Z");
});

test("blended spend adds local growth on top of ai-metrics until the next sync absorbs it", () => {
	const day = "2026-11-18";
	const ok = (totalCost: number) => ({ ok: true as const, today: { date: day, totalCost, messagesSent: 1 }, fetchedAt: 0 });
	const blend = new BlendedSpend();

	assert.deepEqual(blend.value(day, 4), { total: 4, source: "local" });

	blend.applyRemote(ok(40), day, 10); // remote is ahead: it includes subagent calls local logs miss
	assert.deepEqual(blend.value(day, 13), { total: 43, source: "blended" });

	blend.applyRemote(ok(40), day, 15); // unchanged remote keeps the old baseline
	assert.equal(blend.value(day, 15).total, 45);

	blend.applyRemote(ok(52), day, 16); // new sync absorbed the local spend
	assert.equal(blend.value(day, 16).total, 52);
});

test("a failed ai-metrics poll keeps the last good remote value", () => {
	const day = "2026-11-18";
	const blend = new BlendedSpend();
	blend.applyRemote({ ok: true, today: { date: day, totalCost: 30, messagesSent: 1 }, fetchedAt: 0 }, day, 5);
	blend.applyRemote({ ok: false, reason: "offline", fetchedAt: 1 }, day, 8);
	assert.equal(blend.value(day, 8).total, 33);
});

test("a new UTC day drops yesterday's remote total", () => {
	const blend = new BlendedSpend();
	blend.applyRemote({ ok: true, today: { date: "2026-11-17", totalCost: 300, messagesSent: 1 }, fetchedAt: 0 }, "2026-11-17", 0);
	assert.deepEqual(blend.value("2026-11-18", 2), { total: 2, source: "local" });
});

test("before ai-metrics has a row for today, local spend is shown instead of $0", () => {
	const blend = new BlendedSpend();
	blend.applyRemote({ ok: true, today: undefined, fetchedAt: 0 }, "2026-11-18", 6.39);
	assert.deepEqual(blend.value("2026-11-18", 7), { total: 7, source: "local" });
});

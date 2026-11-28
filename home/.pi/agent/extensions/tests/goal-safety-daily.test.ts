import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DailySpendLedger, dailyMessageCostUsd, loadDailyLimit, spentUsd } from "../goal-safety/daily-cap.ts";

function withDaily(run: (ledger: DailySpendLedger, dir: string) => void, limit = 300) {
	const dir = mkdtempSync(join(tmpdir(), "daily-cap-test-"));
	try { run(new DailySpendLedger(dir, () => limit), dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const noon = new Date("2026-11-24T12:00:00Z");

test("spend from many sessions adds up and the cap refuses once crossed", () => withDaily((a, dir) => {
	const b = new DailySpendLedger(dir, () => 300);
	for (let i = 0; i < 14; i++) (i % 2 ? a : b).charge(`s${i}:1`, 20, noon);
	assert.equal(a.read(noon).spentUsd, 280);
	assert.equal(a.admit(10, noon), undefined);
	assert.match(a.admit(25, noon) ?? "", /next request could cost up to \$25/);
	b.charge("s99:1", 20, noon);
	assert.match(a.admit(0, noon) ?? "", /daily spend cap reached: \$300\.00 of \$300/);
}));

test("charges are idempotent per message", () => withDaily(ledger => {
	ledger.charge("s:1", 50, noon);
	ledger.charge("s:1", 50, noon);
	assert.equal(ledger.read(noon).spentUsd, 50);
}));

test("the cap resets at the UTC day boundary", () => withDaily(ledger => {
	ledger.charge("s:1", 400, noon);
	assert.ok(ledger.admit(0, noon));
	assert.equal(ledger.admit(1, new Date("2026-11-25T00:00:01Z")), undefined);
}));

test("ai-metrics total counts, plus local spend since it last changed", () => withDaily(ledger => {
	ledger.charge("s:1", 40, noon);
	ledger.applyRemote({ ok: true, totalUsd: 250 }, noon); // includes Claude Code spend Pi never saw
	assert.equal(ledger.read(noon).spentUsd, 250);
	ledger.charge("s:2", 30, noon);
	assert.equal(ledger.read(noon).spentUsd, 280);
	ledger.applyRemote({ ok: true, totalUsd: 270 }, noon); // absorbed the $30
	assert.equal(ledger.read(noon).spentUsd, 270);
}));

test("a lagging or missing ai-metrics row never lowers spend below local", () => withDaily(ledger => {
	ledger.charge("s:1", 120, noon);
	ledger.applyRemote({ ok: true, totalUsd: undefined }, noon);
	assert.equal(ledger.read(noon).spentUsd, 120);
	ledger.applyRemote({ ok: true, totalUsd: 15 }, noon);
	assert.equal(ledger.read(noon).spentUsd, 120);
	ledger.applyRemote({ ok: false, reason: "offline" }, noon);
	assert.equal(ledger.read(noon).spentUsd, 120);
}));

test("an override raises only today's cap and needs a reason", () => withDaily(ledger => {
	ledger.charge("s:1", 300, noon);
	assert.ok(ledger.admit(0, noon));
	assert.throws(() => ledger.override(100, "  ", noon), /reason/);
	assert.throws(() => ledger.override(Number.NaN, "x", noon), /positive/);
	ledger.override(100, "council round 9", noon);
	assert.equal(ledger.admit(50, noon), undefined);
	assert.ok(ledger.admit(0, new Date("2026-11-25T00:00:01Z")) === undefined);
	ledger.charge("t:1", 300, new Date("2026-11-25T01:00:00Z"));
	assert.ok(ledger.admit(0, new Date("2026-11-25T01:00:00Z")));
}));

test("ai-metrics polls are shared across processes", () => withDaily((a, dir) => {
	const b = new DailySpendLedger(dir, () => 300);
	assert.equal(a.claimPoll(noon), true);
	assert.equal(b.claimPoll(new Date(noon.getTime() + 60_000)), false);
	assert.equal(b.claimPoll(new Date(noon.getTime() + 6 * 60_000)), true);
	assert.equal(a.claimPoll(new Date(noon.getTime() + 6 * 60_000), true), true);
}));

test("unpriced bridge messages are charged at the real model rates when known", () => {
	const usage = { input: 0, output: 1_000_000, cacheRead: 10_000_000, cacheWrite: 0, cost: { total: 0 } };
	assert.equal(dailyMessageCostUsd(usage, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }), 22);
	assert.equal(dailyMessageCostUsd(usage, undefined), 60); // flagship fallback when nothing is known
	assert.equal(dailyMessageCostUsd({ ...usage, cost: { total: 3 } }, undefined), 3);
});

test("daily limit comes from goal-safety.json with a $300 default", () => {
	const dir = mkdtempSync(join(tmpdir(), "daily-cap-config-"));
	try {
		assert.equal(loadDailyLimit(dir), 300);
		writeFileSync(join(dir, "goal-safety.json"), JSON.stringify({ dailyLimitUsd: 450 }));
		assert.equal(loadDailyLimit(dir), 450);
		writeFileSync(join(dir, "goal-safety.json"), JSON.stringify({ dailyLimitUsd: -1 }));
		assert.equal(loadDailyLimit(dir), 300);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("spentUsd is the larger of local and blended", () => {
	const base = { day: "d", chargedMessages: {}, overrides: [], localAtRemoteChange: 10 };
	assert.equal(spentUsd({ ...base, localSpentUsd: 50 }), 50);
	assert.equal(spentUsd({ ...base, localSpentUsd: 50, remoteTotalUsd: 100 }), 140);
});

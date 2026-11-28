# Task budget (goal-safety)

Two rules: a single task never spends more than USD 100, and a UTC day never spends more than the daily cap (USD 300 by default).

## Daily cap

- Shared by every Pi process on this machine (all sessions, panes, Muster/council agents, subagents), in `goal-safety-ledger/daily-<YYYY-MM-DD>.json`.
- Today's spend is the larger of local Pi spend and ai-metrics' total for today plus local spend since that total last changed. ai-metrics also counts Claude Code, so it can block Pi; local covers ai-metrics' lag. ai-metrics is polled at most every 5 minutes across all processes (reusing token-pace's client).
- Unpriced bridge models (`claude-bridge`, cost 0) are charged at the real rates of the catalog model with the same id (e.g. Opus $4/$20/$0.2/$5 per Mtok), falling back to `FALLBACK_RATES_PER_MTOK` only when no priced twin exists.
- Before every provider request, if spend plus that request's worst case would cross the cap, the request is refused. Nothing persists: a new prompt does **not** lift it. It lifts at 00:00 UTC (5pm Arizona), or with `/budget override <usd> <reason>`, which raises today's cap and is recorded in the day file and session.
- A warning appears once a day at 80% of the cap. `/budget` shows today's figures (`/budget refresh` forces an ai-metrics poll).
- Configure in `~/.pi/agent/goal-safety.json`: `{ "dailyLimitUsd": 300 }`. `PI_GOAL_SAFETY_NO_METRICS=1` disables ai-metrics polling (tests).

## Task budget

- **Task** = an active goal (its spend is shared across sessions and restarts), otherwise one user prompt plus everything that runs automatically after it (tool loops, compaction continuations, queued extension messages). Typing a new prompt starts a new task.
- Before every provider request the worst-case cost of that request (current context + headroom at the highest input rate, plus max output) is reserved. If spent + reservations + this request would cross USD 100, the request is aborted and the task is stopped. Stopped goals are marked `blocked`; resuming the same goal stays stopped.
- Models that report no price (e.g. `opencode.cloudflare.dev` gateway models, cost 0) are metered from token counts at flagship fallback rates (`FALLBACK_RATES_PER_MTOK`: $10 in / $50 out / $1 cache read / $12.5 cache write per Mtok). Adjust there if your real rates differ.
- Subagents / child `pi` processes inherit `PI_GOAL_BUDGET_ID` and charge the parent's task.
- Nothing else is blocked: all tools, MCP, codemode and subagents run normally. Ledger/tooling faults cancel only the current request with a visible notice; they never persist a stop.
- Paused/stale goal continuations are discarded so a paused goal can't resume itself.

Ledger: `~/.pi/agent/goal-safety-ledger/<task-id>.json`. To manually lift a stop, delete that file.

Limits: local admission guard. Model calls made outside Pi's provider hooks (non-Pi processes, extensions that call models in-process) are not counted.

Tests: from `~/.pi`, run `node --import tsx --test agent/extensions/tests/goal-safety*.test.ts agent/extensions/tests/token-pace.test.ts agent/extensions/tests/continue-after-compaction.test.ts`.

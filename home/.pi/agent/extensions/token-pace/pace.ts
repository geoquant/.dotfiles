/**
 * Spend pace math and rendering for the token-pace widget.
 *
 * Pace compares today's spend to an even burn toward a daily target over a
 * 24-hour day. Thresholds mark the company AI usage emails ($300 you, $500 you
 * and your manager); they are visibility lines, not limits.
 */

export interface PaceConfig {
	/** Daily spend goal in USD. */
	target: number;
	/** Email thresholds in USD, ascending. First notifies you, second also your manager. */
	thresholds: readonly [number, number];
	/** ColorBrewer diverging palette, cool end to warm end. */
	palette: PaletteName;
}

export const DEFAULT_PACE_CONFIG: PaceConfig = { target: 250, thresholds: [300, 500], palette: "RdYlBu" };

export type PaletteName = keyof typeof PALETTES;

/** ColorBrewer 7-class diverging palettes, cool → warm. */
export const PALETTES = {
	RdYlBu: ["#4575b4", "#91bfdb", "#e0f3f8", "#ffffbf", "#fee090", "#fc8d59", "#d73027"],
	PuOr: ["#542788", "#998ec3", "#d8daeb", "#f7f7f7", "#fee0b6", "#f1a340", "#b35806"],
	BrBG: ["#01665e", "#5ab4ac", "#c7eae5", "#f5f5f5", "#f6e8c3", "#d8b365", "#8c510a"],
} as const;

/** The darkest cool class is unreadable on a dark terminal; lift it one step. */
const LIFTED_COOL: Record<PaletteName, string> = { RdYlBu: "#74add1", PuOr: "#b2abd2", BrBG: "#80cdc1" };

export type PaceStateKey = "early" | "idle" | "under" | "on" | "ahead" | "hot" | "overFirst" | "overSecond";

export interface PaceSnapshot {
	spent: number;
	/** Fraction of the day elapsed, 0..1. */
	elapsed: number;
	/** Spend an even pace would have reached by now. */
	expected: number;
	/** spent / expected; 0 before any time has elapsed. */
	pace: number;
	/** Linear end-of-day projection, or undefined while too early to be meaningful. */
	projected: number | undefined;
	state: PaceStateKey;
	label: string;
}

/** Below this fraction of the day (~30 min) pace and projection are too noisy to show. */
const EARLY_FRACTION = 0.02;

export function computePace(spent: number, elapsed: number, config: PaceConfig): PaceSnapshot {
	const [first, second] = config.thresholds;
	const clamped = Math.min(1, Math.max(0, elapsed));
	const expected = config.target * clamped;
	const pace = expected > 0 ? spent / expected : 0;
	const projected = clamped >= EARLY_FRACTION ? spent / clamped : undefined;
	const { state, label } = classify(spent, pace, projected, clamped, first, second);
	return { spent, elapsed: clamped, expected, pace, projected, state, label };
}

function classify(spent: number, pace: number, projected: number | undefined, elapsed: number, first: number, second: number): { state: PaceStateKey; label: string } {
	if (spent >= second) return { state: "overSecond", label: `past $${second} · manager emailed` };
	if (spent >= first) {
		return projected !== undefined && projected >= second
			? { state: "overFirst", label: `past $${first} · heading to $${second}` }
			: { state: "overFirst", label: `past $${first} · emailed` };
	}
	if (elapsed < EARLY_FRACTION || projected === undefined) return { state: "early", label: "warming up" };
	if (projected >= second) return { state: "hot", label: `on track past $${second}` };
	if (pace < 0.5) return { state: "idle", label: "well under pace" };
	if (pace < 0.85) return { state: "under", label: "under pace" };
	if (pace <= 1.15) return { state: "on", label: "on pace" };
	return { state: "ahead", label: "ahead of pace" };
}

export function stateColor(state: PaceStateKey, palette: PaletteName): string | undefined {
	const p = PALETTES[palette];
	switch (state) {
		case "idle": return LIFTED_COOL[palette];
		case "under": return p[1];
		case "on": return p[3];
		case "ahead": return p[4];
		case "hot":
		case "overFirst": return p[5];
		case "overSecond": return p[6];
		case "early": return undefined;
	}
}

/** Minimal styling surface so rendering stays testable without a terminal. */
export interface PaceStyle {
	color(hex: string | undefined, text: string): string;
	bold(text: string): string;
	dim(text: string): string;
	visibleWidth(text: string): number;
}

export const PLAIN_STYLE: PaceStyle = {
	color: (_hex, text) => text,
	bold: (text) => text,
	dim: (text) => text,
	visibleWidth: (text) => [...text].length,
};

export function ansiStyle(enabled: boolean): PaceStyle {
	if (!enabled) return PLAIN_STYLE;
	const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(";");
	return {
		color: (hex, text) => (hex ? `\x1b[38;2;${rgb(hex)}m${text}\x1b[39m` : text),
		bold: (text) => `\x1b[1m${text}\x1b[22m`,
		dim: (text) => `\x1b[2m${text}\x1b[22m`,
		visibleWidth: (text) => [...text.replace(/\x1b\[[0-9;]*m/g, "")].length,
	};
}

const money = (n: number) => `$${Math.round(n)}`;

export interface RenderInput {
	snapshot: PaceSnapshot;
	config: PaceConfig;
	width: number;
	/** Minutes remaining in the day. */
	minutesLeft: number;
	/** True when today's total includes estimated (not provider-reported) costs. */
	estimated?: boolean;
}

/**
 * Render one line. Wide terminals get the bar; narrow ones drop the bar, then
 * the label, so the dollar figure and pace always survive.
 */
export function renderPaceLine(input: RenderInput, style: PaceStyle): string {
	const { snapshot: s, config, width, minutesLeft } = input;
	const hex = stateColor(s.state, config.palette);
	const c = (text: string) => style.color(hex, text);
	const spent = style.bold(c(`${input.estimated ? "~" : ""}${money(s.spent)}`)) + style.dim(`/${money(config.target)}`);
	const pace = s.projected !== undefined ? style.bold(c(`${s.pace.toFixed(2)}×`)) : "";
	const label = c(s.label);
	const proj = s.projected !== undefined && s.elapsed < 1 ? style.dim("→ ") + c(money(s.projected)) : "";
	const hoursLeft = Math.floor(minutesLeft / 60);
	const left = style.dim(hoursLeft > 0 ? `${hoursLeft}h left` : "<1h left");

	const join = (parts: string[]) => parts.filter(Boolean).join(style.dim(" · "));
	const candidates = [
		() => `${spent} ${bar(s.spent, config, 24, hex, style)} ${join([[pace, label].filter(Boolean).join(" "), proj, left])}`,
		() => `${spent} ${bar(s.spent, config, 12, hex, style)} ${join([[pace, label].filter(Boolean).join(" "), proj])}`,
		() => join([`${spent} ${pace}`.trim(), label, proj]),
		() => join([`${spent} ${pace}`.trim(), proj]),
		() => `${spent} ${pace}`.trim(),
	];
	for (const candidate of candidates) {
		const line = candidate();
		if (style.visibleWidth(line) <= width) return line;
	}
	return candidates[candidates.length - 1]!();
}

/** Bar scaled so the higher threshold sits at 5/6 of its width. ┊ first threshold, ┃ second. */
function bar(spent: number, config: PaceConfig, cells: number, hex: string | undefined, style: PaceStyle): string {
	const [first, second] = config.thresholds;
	const max = second * 1.2;
	const cell = max / cells;
	const atFirst = Math.round(first / cell);
	const atSecond = Math.round(second / cell);
	let out = "";
	for (let i = 0; i < cells; i++) {
		const filled = (i + 0.5) * cell <= spent;
		const glyph = i === atFirst ? "┊" : i === atSecond ? "┃" : filled ? "█" : "░";
		out += filled ? style.color(hex, glyph) : style.dim(glyph);
	}
	return style.dim("▕") + out + style.dim("▏");
}

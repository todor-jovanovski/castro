// Limit windows as meters: a label, a bar that glides to each new number with the time gone in the window behind it, the
// share used and when it begins anew.
import { elapsedShare, type LimitWindow, windowAt } from "../usage/limit-windows.ts";
import { type Line, run, toText } from "./ink.ts";
import { bar } from "./light.ts";
import { resetText } from "./meters.ts";
import type { Motion } from "./motion.ts";
import { fuel, type Paint } from "./tones.ts";

export interface MeterOptions {
	barWidth: number;
	/** Whether to say when each window begins anew. */
	resets: boolean;
	/** What the windows belong to, such as their provider, when windows of several are shown at once. */
	scope?: string;
	/** How wide the labels are, padded, so the bars of windows shown one under another line up. */
	labelWidth?: number;
}

/** One meter per window, as `5h ━━━━━━━━ 26% 3h 48m`, each bar gliding from the number it showed to the next. */
export function meterLines(
	{ tones, mode }: Paint,
	motion: Motion,
	windows: readonly LimitWindow[],
	now: number,
	{ barWidth, resets, scope = "", labelWidth }: MeterOptions,
): string[] {
	return windows.map((stored) => {
		const window = windowAt(stored, now);
		// A meter appears empty and fills to its number, once.
		const used = motion.glide(`meter:${scope}:${window.kind}:${window.label}`, window.used / 100, 900, 0);
		const percent = `${Math.round(used * 100)}%`;
		const line: Line = [
			run(`${labelWidth ? window.label.padEnd(labelWidth) : window.label} `, tones.muted),
			...bar(
				used,
				barWidth,
				{ used: fuel(tones, used), gone: tones.faint, rest: tones.line },
				elapsedShare(window, now),
			),
			run(` ${labelWidth ? percent.padStart(4) : percent}`, fuel(tones, used)),
		];
		if (resets && window.resetsAt !== undefined) line.push(run(` ${resetText(window.resetsAt, now)}`, tones.faint));
		return toText(line, mode);
	});
}

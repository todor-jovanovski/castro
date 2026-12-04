// Limit windows as meters: a label, a bar that glides to each new number, the share used and when it resets, as the
// agent's footer and the orchestrator show them.
import { elapsedShare, type LimitWindow, windowAt } from "../usage/limit-windows.ts";
import { bar, resetText } from "./meters.ts";
import { type Frames, Glide } from "./motion.ts";
import type { Paint } from "./palette.ts";

export interface MeterOptions {
	barWidth: number;
	/** Whether to say when each window resets. */
	resets: boolean;
	/** What the windows belong to, such as their provider, when windows of several are shown at once. */
	scope?: string;
	/** How wide the labels are, padded, so the bars of windows shown one under another line up. */
	labelWidth?: number;
}

/** Draws limit windows, each bar gliding from the number it showed to the next. */
export class LimitMeters {
	readonly #frames: Frames;
	readonly #glides = new Map<string, Glide>();

	constructor(frames: Frames) {
		this.#frames = frames;
	}

	/** One meter per window, as `5h ━━━━╸───── 26% 3h 48m`. */
	render(paint: Paint, windows: readonly LimitWindow[], now: number, options: MeterOptions): string[] {
		return windows.map((stored) => {
			const window = windowAt(stored, now);
			const share = window.used / 100;
			const key = `${options.scope ?? ""}:${window.kind}:${window.label}`;
			let glide = this.#glides.get(key);
			if (!glide) {
				// A meter appears empty and fills to its number, once.
				glide = new Glide(0, 900);
				this.#glides.set(key, glide);
			}
			this.#frames.until(glide.set(share, now));
			const shown = glide.value(now);
			const { subtle, muted } = paint.colors;
			const percent = `${Math.round(shown * 100)}%`;
			const parts = [
				paint.fg(subtle, options.labelWidth ? window.label.padEnd(options.labelWidth) : window.label),
				bar(paint, shown, options.barWidth, { pace: elapsedShare(window, now) }),
				paint.fg(paint.fill(shown), options.labelWidth ? percent.padStart(4) : percent),
			];
			if (options.resets && window.resetsAt !== undefined) parts.push(paint.fg(muted, resetText(window.resetsAt, now)));
			return parts.join(" ");
		});
	}
}

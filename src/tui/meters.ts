// Meters for Castro's terminal UI: thin bars for how much of a limit window or of the context is used, in half-cell
// steps, with the part of a limit window's time already gone shown lighter behind the bar, so a bar past it says you are
// using the window faster than it lasts.
import type { Color } from "@earendil-works/pi-tui";
import type { Paint } from "./palette.ts";

export interface BarOptions {
	/** The bar's color; by default the color of how full it is. */
	color?: Color;
	/** How far into its window the time is, from 0 to 1, drawn lighter behind the bar. */
	pace?: number;
}

/** A bar of a share from 0 to 1, a given number of cells wide. */
export function bar(paint: Paint, share: number, width: number, options: BarOptions = {}): string {
	if (width <= 0) return "";
	const clamped = Math.min(1, Math.max(0, share));
	const halves = Math.round(clamped * width * 2);
	const fill = options.color ?? paint.fill(clamped);
	const pace = options.pace === undefined ? 0 : Math.round(Math.min(1, Math.max(0, options.pace)) * width);
	const full = Math.floor(halves / 2);
	const half = halves % 2;
	const filledCells = full + half;
	const behind = Math.max(0, pace - filledCells);
	const track = width - filledCells - behind;
	// Each run of one color is one styled run, so a bar costs three escapes at most rather than one a cell.
	return (
		paint.fg(fill, `${"━".repeat(full)}${half ? "╸" : ""}`) +
		paint.fg(paint.colors.highlightHigh, "━".repeat(behind)) +
		paint.fg(paint.colors.highlightMed, "━".repeat(track))
	);
}

/** A share as a percentage, whole. */
export function percent(share: number): string {
	return `${Math.round(share * 100)}%`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When something resets, as briefly as is clear: in 42m, in 3h 48m, or on a day and time within the week. */
export function resetText(resetsAt: number, now: number): string {
	const left = resetsAt - now;
	if (left < MINUTE) return "now";
	if (left < HOUR) return `${Math.floor(left / MINUTE)}m`;
	if (left < DAY) {
		const minutes = Math.floor((left % HOUR) / MINUTE);
		return `${Math.floor(left / HOUR)}h${minutes ? ` ${String(minutes).padStart(2, "0")}m` : ""}`;
	}
	const date = new Date(resetsAt);
	const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	if (left < 6 * DAY) return `${date.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
	return `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${time}`;
}

/** A count of tokens, as pi's footer writes them: 950, 1.2k, 34k, 1.2M. */
export function tokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
}

/** How long ago a time was, briefly: 12s, 4m, 2h, 3d. */
export function ago(time: number, now: number): string {
	const elapsed = Math.max(0, now - time);
	if (elapsed < MINUTE) return `${Math.floor(elapsed / 1000)}s`;
	if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
	if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
	return `${Math.floor(elapsed / DAY)}d`;
}

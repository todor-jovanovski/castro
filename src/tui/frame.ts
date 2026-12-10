// What Castro's overlays over the agent's transcript share: a frame around their lines, their header, and the keys they
// take and the notes they show along their foot, on as many lines as a narrow pane needs.
import { type Color, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Paint } from "./palette.ts";

/** Lines inside a rounded frame, as wide as the width. */
export function framed(paint: Paint, width: number, content: (inner: number) => string[]): string[] {
	const { highlightHigh } = paint.colors;
	const inner = Math.max(10, width - 2);
	const side = paint.fg(highlightHigh, "│");
	const lines = content(inner).map((line) => {
		const cut = truncateToWidth(line, inner, "");
		return `${side}${cut}${" ".repeat(Math.max(0, inner - visibleWidth(cut)))}${side}`;
	});
	return [
		paint.fg(highlightHigh, `╭${"─".repeat(inner)}╮`),
		...lines,
		paint.fg(highlightHigh, `╰${"─".repeat(inner)}╯`),
	];
}

/** An overlay's title line, Castro's mark and name with what it shows, and something on the right, then a rule. */
export function overlayHeader(paint: Paint, width: number, what: string, right = ""): string[] {
	const { iris, subtle, highlightMed } = paint.colors;
	const title = ` ${paint.style("◆", { fg: iris })} ${paint.style("castro", { fg: iris, bold: true })} ${paint.fg(subtle, what)}`;
	const pad = Math.max(1, width - visibleWidth(title) - visibleWidth(right) - 1);
	return [`${title}${" ".repeat(pad)}${right}`, paint.fg(highlightMed, "─".repeat(width))];
}

/**
 * The keys an overlay takes, as key and what it does, along its foot, on as many lines as the width needs, and
 * something on the right of the last, such as a count.
 */
export function keyHints(
	paint: Paint,
	width: number,
	keys: readonly (readonly [string, string])[],
	right = "",
): string[] {
	const { text, muted } = paint.colors;
	const hints = keys.map(([key, what]) => `${paint.fg(text, key)} ${paint.fg(muted, what)}`);
	return joinedLines(hints, paint.fg(muted, " · "), width, { right });
}

/**
 * Parts joined by a separator, on lines no wider than the width, breaking only between parts, each line after the lead;
 * something on the right ends the last line, or a line of its own where it does not fit beside it.
 */
export function joinedLines(
	parts: readonly string[],
	separator: string,
	width: number,
	{ lead = " ", right = "" }: { lead?: string; right?: string } = {},
): string[] {
	const lines: string[] = [];
	let line = "";
	for (const part of parts) {
		const longer = `${line}${separator}${part}`;
		if (line && visibleWidth(longer) <= width) {
			line = longer;
			continue;
		}
		if (line) lines.push(line);
		line = `${lead}${part}`;
	}
	if (line) lines.push(line);
	if (!right) return lines;
	const last = lines.at(-1) ?? "";
	const gap = width - visibleWidth(last) - visibleWidth(right) - 1;
	if (last && gap >= 3) lines[lines.length - 1] = `${last}${" ".repeat(gap)}${right}`;
	else lines.push(`${" ".repeat(Math.max(1, width - visibleWidth(right) - 1))}${right}`);
	return lines;
}

/** The most lines a note along an overlay's foot takes, its last cut short beyond them. */
const NOTE_LINES = 3;

/** A note along an overlay's foot, in a color, on as many lines as the width needs, up to a few. */
export function noteLines(paint: Paint, color: Color, text: string, width: number): string[] {
	const lines = wrapTextWithAnsi(text, Math.max(1, width - 1));
	if (lines.length > NOTE_LINES) {
		lines.length = NOTE_LINES;
		lines[NOTE_LINES - 1] = truncateToWidth(`${lines[NOTE_LINES - 1]} …`, width - 1, "…");
	}
	return lines.map((line) => ` ${paint.fg(color, line)}`);
}

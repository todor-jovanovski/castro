// What Castro's overlays over the agent's transcript share: a frame around their lines, their header, the keys they take
// along their foot, and a note that fades.
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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

/** The keys an overlay takes, as key and what it does, along its foot. */
export function keyHints(paint: Paint, keys: readonly (readonly [string, string])[]): string {
	const { text, muted } = paint.colors;
	return ` ${keys.map(([key, what]) => `${paint.fg(text, key)} ${paint.fg(muted, what)}`).join(paint.fg(muted, " · "))}`;
}

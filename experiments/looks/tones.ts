// The colors of every look, made from the ones your terminal reports: three inks between its text and its background,
// and its own blue, yellow, green and red for what works, asks, is done and failed, as Casterm's lights are. An ink
// that would be hard to read moves away from the background until it is not.
import { type Color, colorToRgb, mixColors, parseColor, rgbColor, type TerminalColors } from "@earendil-works/pi-tui";

export interface Tones {
	dark: boolean;
	ground: Color;
	/** What is read, what goes with it, what labels it, and what is over. */
	text: Color;
	soft: Color;
	muted: Color;
	faint: Color;
	/** Hairlines and frames. */
	line: Color;
	/** Fills: a hollow, a raised surface, and what lies on that. */
	raised: Color;
	lifted: Color;
	accent: Color;
	works: Color;
	asks: Color;
	done: Color;
	failed: Color;
	link: Color;
}

const DUSK = {
	foreground: "#e8e0da",
	background: "#3e3642",
	hues: ["#ff9398", "#90e7b6", "#fcd08b", "#9bbbf5", "#e9a7e3", "#a4dff2"],
};

function luminance(color: Color): number {
	const { r, g, b } = colorToRgb(color);
	const linear = (channel: number) => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(one: Color, other: Color): number {
	const [a, b] = [luminance(one), luminance(other)];
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function solid(color: Color): Color {
	const { r, g, b } = colorToRgb(color);
	return rgbColor(Math.round(r), Math.round(g), Math.round(b));
}

/** A color part of the way to another. */
export function mixed(from: Color, to: Color, share: number): Color {
	if (share <= 0) return from;
	if (share >= 1) return to;
	return solid(mixColors(from, to, share, "srgb"));
}

/** A color, moved toward another until it stands out from the ground enough. */
function readable(color: Color, toward: Color, ground: Color, least: number): Color {
	for (let share = 0; share <= 1; share += 0.05) {
		const moved = mixed(color, toward, share);
		if (contrast(moved, ground) >= least) return moved;
	}
	return toward;
}

export function tonesOf(reported: TerminalColors): Tones {
	const rgb = (color: { r: number; g: number; b: number }) => rgbColor(color.r, color.g, color.b);
	const ground = reported.background ? rgb(reported.background) : parseColor(DUSK.background);
	const text = reported.foreground ? rgb(reported.foreground) : parseColor(DUSK.foreground);
	const dark = luminance(ground) < luminance(text);
	const hue = (slot: number) => {
		const own = reported.palette?.[slot];
		return readable(own ? rgb(own) : parseColor(DUSK.hues[slot - 1] ?? DUSK.foreground), text, ground, 4.5);
	};
	const ink = (share: number, least: number) => readable(mixed(text, ground, share), text, ground, least);
	return {
		dark,
		ground,
		text,
		soft: ink(0.2, 5.5),
		muted: ink(0.4, 4.5),
		faint: ink(0.56, 3),
		line: mixed(text, ground, dark ? 0.74 : 0.8),
		raised: mixed(ground, dark ? text : parseColor("#5a5478"), dark ? 0.09 : 0.07),
		lifted: mixed(ground, dark ? text : parseColor("#5a5478"), dark ? 0.18 : 0.15),
		accent: hue(5),
		works: hue(4),
		asks: hue(3),
		done: hue(2),
		failed: hue(1),
		link: hue(6),
	};
}

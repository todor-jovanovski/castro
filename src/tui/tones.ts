// The colors of Castro's terminal UI, made from the ones your terminal reports: three inks between its text and its
// background, and its own blue, yellow, green and red for what works, asks, is done and failed. An ink that would be
// hard to read moves away from the background until it is not, so every theme reads well.
import {
	type Color,
	colorToRgb,
	mixColors,
	parseColor,
	rgbColor,
	styleText,
	type TerminalColorMode,
	type TerminalColors,
	type TextStyle,
} from "@earendil-works/pi-tui";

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
	accent: Color;
	works: Color;
	asks: Color;
	done: Color;
	failed: Color;
	link: Color;
	/** The lamp, which on a bright ground has to be a color to be a light. */
	lamp: Color;
}

/** What a terminal that reports no colors is taken to have, whose look is Casterm's: Dusk or Day. */
const FALLBACK = {
	dark: {
		foreground: "#e8e0da",
		background: "#3e3642",
		hues: ["#ff9398", "#90e7b6", "#fcd08b", "#9bbbf5", "#e9a7e3", "#a4dff2"],
	},
	light: {
		foreground: "#373547",
		background: "#fffefa",
		hues: ["#c82d40", "#007041", "#a46311", "#3a5ec0", "#a53d9f", "#006d90"],
	},
};

function luminance(color: Color): number {
	const { r, g, b } = colorToRgb(color);
	const linear = (channel: number) => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** How well a color stands out from another, from 1 to 21, as WCAG counts it. */
export function contrast(one: Color, other: Color): number {
	const [a, b] = [luminance(one), luminance(other)];
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** A color part of the way to another. */
export function mixed(from: Color, to: Color, share: number): Color {
	if (share <= 0) return from;
	if (share >= 1) return to;
	const { r, g, b } = colorToRgb(mixColors(from, to, share, "srgb"));
	return rgbColor(Math.round(r), Math.round(g), Math.round(b));
}

/** A color, moved toward another until it stands out from the ground enough. */
function readable(color: Color, toward: Color, ground: Color, least: number): Color {
	for (let share = 0; share <= 1; share += 0.05) {
		const moved = mixed(color, toward, share);
		if (contrast(moved, ground) >= least) return moved;
	}
	return toward;
}

/** The tones of a terminal's colors; `guess` is what one that does not report its background is taken for. */
export function tonesOf(reported: TerminalColors, guess: "dark" | "light" = "dark"): Tones {
	const rgb = (color: { r: number; g: number; b: number }) => rgbColor(color.r, color.g, color.b);
	const background = reported.background && rgb(reported.background);
	const foreground = reported.foreground && rgb(reported.foreground);
	const isDark = background ? luminance(background) < (foreground ? luminance(foreground) : 0.18) : guess === "dark";
	const fallback = FALLBACK[isDark ? "dark" : "light"];
	const ground = background ?? parseColor(fallback.background);
	const text = foreground && background ? foreground : parseColor(fallback.foreground);
	const hue = (slot: number) => {
		const own = reported.palette?.[slot];
		return readable(own ? rgb(own) : parseColor(fallback.hues[slot - 1] ?? fallback.foreground), text, ground, 4.5);
	};
	const ink = (share: number, least: number) => readable(mixed(text, ground, share), text, ground, least);
	const asks = hue(3);
	return {
		dark: isDark,
		ground,
		text,
		soft: ink(0.2, 5.5),
		muted: ink(0.4, 4.5),
		faint: ink(0.56, 3),
		line: mixed(text, ground, isDark ? 0.74 : 0.8),
		accent: hue(5),
		works: hue(4),
		asks,
		done: hue(2),
		failed: hue(1),
		link: hue(6),
		lamp: isDark ? mixed(asks, parseColor("#ffffff"), 0.6) : parseColor("#f0a62f"),
	};
}

/** The color of a share that fills up: plain while there is room, then that of what asks, then that of what failed. */
export function fuel(tones: Tones, share: number): Color {
	return share >= 0.85 ? tones.failed : share >= 0.6 ? tones.asks : tones.soft;
}

/** Writes text in the tones, in the color mode the terminal takes. */
export class Paint {
	readonly tones: Tones;
	readonly mode: TerminalColorMode;

	constructor(tones: Tones, mode: TerminalColorMode) {
		this.tones = tones;
		this.mode = mode;
	}

	style(text: string, style: TextStyle): string {
		return text ? styleText(text, style, this.mode) : "";
	}

	fg(color: Color, text: string): string {
		return this.style(text, { fg: color });
	}

	bold(color: Color, text: string): string {
		return this.style(text, { fg: color, bold: true });
	}
}

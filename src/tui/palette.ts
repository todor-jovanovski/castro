// Castro's colors: Rosé Pine, as the editor's colorscheme, in its dark main variant or its light dawn variant as the
// terminal is dark or light (https://rosepinetheme.com/palette). Castro's own parts of the terminal UI, the agent's
// header and footer and the orchestrator, draw with these, so they match the editor beside them.
import {
	type Color,
	mixColors,
	parseColor,
	styleText,
	type TerminalColorMode,
	type TextStyle,
} from "@earendil-works/pi-tui";

export interface Palette {
	appearance: "dark" | "light";
	base: Color;
	surface: Color;
	overlay: Color;
	muted: Color;
	subtle: Color;
	text: Color;
	love: Color;
	gold: Color;
	rose: Color;
	pine: Color;
	foam: Color;
	iris: Color;
	highlightLow: Color;
	highlightMed: Color;
	highlightHigh: Color;
}

type PaletteHex = Record<Exclude<keyof Palette, "appearance">, string>;

const MAIN: PaletteHex = {
	base: "#191724",
	surface: "#1f1d2e",
	overlay: "#26233a",
	muted: "#6e6a86",
	subtle: "#908caa",
	text: "#e0def4",
	love: "#eb6f92",
	gold: "#f6c177",
	rose: "#ebbcba",
	pine: "#31748f",
	foam: "#9ccfd8",
	iris: "#c4a7e7",
	highlightLow: "#21202e",
	highlightMed: "#403d52",
	highlightHigh: "#524f67",
};

const DAWN: PaletteHex = {
	base: "#faf4ed",
	surface: "#fffaf3",
	overlay: "#f2e9e1",
	muted: "#9893a5",
	subtle: "#797593",
	text: "#575279",
	love: "#b4637a",
	gold: "#ea9d34",
	rose: "#d7827e",
	pine: "#286983",
	foam: "#56949f",
	iris: "#907aa9",
	highlightLow: "#f4ede8",
	highlightMed: "#dfdad9",
	highlightHigh: "#cecacd",
};

function toPalette(appearance: "dark" | "light", hex: PaletteHex): Palette {
	const colors = Object.fromEntries(Object.entries(hex).map(([name, value]) => [name, parseColor(value)]));
	return { appearance, ...(colors as Omit<Palette, "appearance">) };
}

const PALETTES = { dark: toPalette("dark", MAIN), light: toPalette("light", DAWN) };

export function palette(appearance: "dark" | "light"): Palette {
	return PALETTES[appearance];
}

/** Draws text in Castro's colors, in the color mode the terminal takes. */
export class Paint {
	readonly colors: Palette;
	readonly mode: TerminalColorMode;

	constructor(colors: Palette, mode: TerminalColorMode) {
		this.colors = colors;
		this.mode = mode;
	}

	style(text: string, style: TextStyle): string {
		return text ? styleText(text, style, this.mode) : "";
	}

	fg(color: Color, text: string): string {
		return this.style(text, { fg: color });
	}

	/** A color part of the way to another, mixed as the eye sees it. */
	mix(from: Color, to: Color, amount: number): Color {
		if (amount <= 0) return from;
		if (amount >= 1) return to;
		return mixColors(from, to, amount, "oklch");
	}

	/** The color of a share that fills up: foam while there is room, gold as it gets tight, love near the end. */
	fill(share: number): Color {
		const { foam, gold, love } = this.colors;
		if (share <= 0.5) return foam;
		if (share <= 0.75) return this.mix(foam, gold, (share - 0.5) / 0.25);
		if (share <= 0.9) return this.mix(gold, love, (share - 0.75) / 0.15);
		return love;
	}
}

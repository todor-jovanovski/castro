import { colorToRgb, indexedColor, rgbColor } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { asked, contrast, tonesOf } from "./tones.ts";

const rgb = (hex: string) => ({
	r: Number.parseInt(hex.slice(1, 3), 16),
	g: Number.parseInt(hex.slice(3, 5), 16),
	b: Number.parseInt(hex.slice(5, 7), 16),
});
const theme = (foreground: string, background: string, ...hues: string[]) => ({
	foreground: rgb(foreground),
	background: rgb(background),
	palette: [rgb(background), ...hues.map(rgb)],
});

const THEMES = {
	"Rosé Pine Dawn": theme("#575279", "#faf4ed", "#b4637a", "#286983", "#ea9d34", "#56949f", "#907aa9", "#d7827e"),
	"Solarized Dark": theme("#839496", "#002b36", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198"),
	"xterm on black": theme("#e5e5e5", "#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd"),
};

describe("the tones of a terminal's colors", () => {
	it.each(Object.entries(THEMES))("can be read on %s, whatever its palette", (_name, colors) => {
		const { ground, text, soft, muted, faint, works, asks, done, failed, accent, link } = tonesOf(colors);
		const best = contrast(text, ground);
		for (const hue of [works, asks, done, failed, accent, link])
			expect(contrast(hue, ground)).toBeGreaterThanOrEqual(Math.min(4.5, best));
		expect(contrast(muted, ground)).toBeGreaterThanOrEqual(Math.min(4.5, best));
		expect(contrast(faint, ground)).toBeGreaterThanOrEqual(Math.min(3, best));
		expect(contrast(soft, ground)).toBeGreaterThanOrEqual(contrast(muted, ground));
	});

	it("tell a bright ground from a dark one, and guess where the terminal does not say", () => {
		expect(tonesOf(THEMES["Rosé Pine Dawn"]).dark).toBe(false);
		expect(tonesOf(THEMES["Solarized Dark"]).dark).toBe(true);
		expect(tonesOf({}, "light").dark).toBe(false);
		expect(colorToRgb(tonesOf({}).text)).not.toEqual(colorToRgb(tonesOf({}, "light").text));
	});
});

describe("a color in a terminal of 256", () => {
	it("is the nearest of them, a gray for what is almost one, and as it is where there are more", () => {
		const soft = rgbColor(198, 190, 188);
		expect(asked(soft, "truecolor")).toBe(soft);
		expect(asked(soft, "256color")).toEqual(indexedColor(250));
		expect(asked(rgbColor(144, 231, 182), "256color")).toEqual(indexedColor(115));
		expect(asked(rgbColor(0, 0, 0), "256color")).toEqual(indexedColor(16));
		expect(asked(indexedColor(4), "256color")).toEqual(indexedColor(4));
	});
});

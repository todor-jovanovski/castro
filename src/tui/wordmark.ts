// Castro's wordmark, in half blocks, colored from iris to foam, with a band of light that sweeps across it once.
import type { Paint } from "./palette.ts";

export const WORDMARK = ["▄▀▀ ▄▀▄ ▄▀▀ ▀█▀ █▀▄ ▄▀▄", "▀▄▄ █▀█ ▄▄▀  █  █▀▄ ▀▄▀"];
export const WORDMARK_WIDTH = 23;
/** How long the band of light takes to cross. */
export const SHIMMER_MS = 1100;
const BAND = 3.5;

/** The wordmark's lines, with the band of light where it is at a time, if it is crossing. */
export function wordmark(paint: Paint, shimmerProgress: number | undefined): string[] {
	const { iris, foam, text } = paint.colors;
	const center = shimmerProgress === undefined ? undefined : -BAND + shimmerProgress * (WORDMARK_WIDTH + 2 * BAND);
	return WORDMARK.map((line) =>
		[...line]
			.map((glyph, column) => {
				if (glyph === " ") return glyph;
				const base = paint.mix(iris, foam, column / (WORDMARK_WIDTH - 1));
				const light = center === undefined ? 0 : Math.max(0, 1 - Math.abs(column - center) / BAND);
				return paint.style(glyph, { fg: paint.mix(base, text, light * 0.85), bold: true });
			})
			.join(""),
	);
}

// Light on lines: what lies in it, what is crossed by a band of it, and what comes out of the dark as it is written.
import { type Color, visibleWidth } from "@earendil-works/pi-tui";
import { filled, Joined, type Line, mark, type Run, run, width } from "./ink.ts";
import type { Motion } from "./motion.ts";
import { mixed } from "./tones.ts";

const STEPS = 12;

type Ramp = (share: number) => Color;
/** The ramps from a color to others, as most are asked for in every frame. */
const ramps = new WeakMap<Color, WeakMap<Color, Ramp>>();

/** Colors between two, in steps, so letters beside each other often share one. */
export function ramp(from: Color, to: Color): Ramp {
	let others = ramps.get(from);
	if (!others) {
		others = new WeakMap();
		ramps.set(from, others);
	}
	let known = others.get(to);
	if (!known) {
		const colors = Array.from({ length: STEPS + 1 }, (_, step) => mixed(from, to, step / STEPS));
		known = (share) => colors[Math.round(Math.min(1, Math.max(0, share)) * STEPS)] as Color;
		others.set(to, known);
	}
	return known;
}

/** Text whose letters each take a color of their own, joined where they are the same. */
function lettered(text: string, colorAt: (index: number) => Color, more: Omit<Run, "t" | "fg"> = {}): Line {
	const line: Line = [];
	[...text].forEach((letter, index) => {
		const fg = colorAt(index);
		const last = line.at(-1);
		if (last && last.fg === fg) last.t += letter;
		else line.push({ ...more, t: letter, fg });
	});
	return line;
}

/** A soft band of light that crosses a text again and again, as long as anything moves. */
export function shimmering(text: string, motion: Motion, from: Color, to: Color): Line {
	if (motion.isResting) return [run(text, from)];
	const { now } = motion;
	const color = ramp(from, to);
	const letters = [...text].length;
	const band = 5;
	const at = (((now / 1000) * 18) % (letters + 26)) - band;
	return lettered(text, (index) => {
		const away = Math.abs(index - at);
		return color(away >= band ? 0 : 0.5 * (1 + Math.cos((Math.PI * away) / band)));
	});
}

/** The last letters of what is being written come out of the dark, the newest darkest. */
export function comingOut(lines: Line[], from: Color, ink: Color, letters = 28): Line[] {
	const last = lines.at(-1);
	if (!last) return lines;
	let left = letters;
	const lit: Line = [];
	for (const one of [...last].reverse()) {
		if (left <= 0 || one.raw !== undefined || one.mark) {
			lit.unshift(one);
			continue;
		}
		const { t, fg = ink, ...more } = one;
		const all = [...t];
		const fresh = all.slice(-left);
		const color = ramp(from, fg);
		const newest = letters - left;
		const glowing = lettered(fresh.join(""), (index) => color((newest + fresh.length - index) / letters), more);
		const old = all.slice(0, all.length - fresh.length).join("");
		lit.unshift(...(old ? [{ ...one, t: old }] : []), ...glowing);
		left -= fresh.length;
	}
	return [...lines.slice(0, -1), lit];
}

/** How much of a cell a shade covers, and for how many cells the light runs out in it. */
const SHADES = [
	{ shade: "▓", covers: 0.75, cells: 4 },
	{ shade: "▒", covers: 0.5, cells: 5 },
	{ shade: "░", covers: 0.25, cells: 6 },
];
/** The cells in which a light runs out. */
const TAIL = SHADES.reduce((sum, each) => sum + each.cells, 0);

/** Lines that lie in a light, which falls from their left and runs out behind the last word; `light` is its color by
 * how strong it is, from `near` at its source to `far` at that word. */
export function inLight(lines: Line[], light: (share: number) => Color, near: number, far: number): Line[] {
	const long = Math.max(...lines.map(width)) + 1;
	const falls = ramp(light(near), light(far));
	// Shades let through what is behind them, so the light ends without an edge on whatever the terminal shows there.
	const tail = SHADES.flatMap(({ shade, covers, cells }, at) => {
		const before = SHADES.slice(0, at).reduce((sum, each) => sum + each.cells, 0);
		return Array.from({ length: cells }, (_, cell) =>
			mark(shade, light((far * (1 - (before + cell + 1) / (TAIL + 1))) / covers)),
		);
	});
	return lines.map((line) => {
		const joined = new Joined();
		let column = 0;
		for (const { t, fg, ...more } of filled(line, long)) {
			for (const letter of t) {
				joined.add(letter, fg, { ...more, bg: falls(column / long) });
				column += visibleWidth(letter);
			}
		}
		return [...joined.line, ...tail];
	});
}

/** Lines that belong to a mark above them hang on its light, which falls down the gutter and runs out; a knot in the
 * thread takes the place of a piece of it. */
export function hanging(lines: Line[], color: (share: number) => Color, knots?: ReadonlyMap<number, string>): Line[] {
	const last = Math.max(1, lines.length - 1);
	return lines.map((line, index) => [mark(" "), mark(knots?.get(index) ?? "│ ", color(index / last)), ...line]);
}

/** A bar of a share from 0 to 1, with how far the time in it is gone behind it. */
export function bar(share: number, cells: number, colors: { used: Color; gone: Color; rest: Color }, pace = 0): Line {
	const used = Math.round(Math.min(1, Math.max(0, share)) * cells);
	const gone = Math.max(0, Math.round(Math.min(1, Math.max(0, pace)) * cells) - used);
	return [
		run("━".repeat(used), colors.used),
		run("━".repeat(gone), colors.gone),
		run("━".repeat(cells - used - gone), colors.rest),
	];
}

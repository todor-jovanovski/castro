// Lines as runs of text with a style each, which every look writes with: they are wrapped, cut, filled and lit as runs,
// and turned into escape sequences last.
import { backgroundAnsi, type Color, styleText, type TerminalColorMode, visibleWidth } from "@earendil-works/pi-tui";
import { mixed, type Tones } from "./tones.ts";

export interface Run {
	t: string;
	fg?: Color;
	bg?: Color;
	bold?: boolean;
	italic?: boolean;
	under?: boolean;
	strike?: boolean;
	/** The width of text that is styled already, as the message editor's. */
	raw?: number;
	/** Drawn beside the words and not one of them, so a selection leaves it out; `between` parts a change's two sides. */
	mark?: true | "between";
}
export type Line = Run[];

/** A line of a look, with what a click on it does, which is told the column. */
export interface Row {
	line: Line;
	act?: (column: number) => void;
}

export const run = (t: string, fg?: Color, more: Omit<Run, "t" | "fg"> = {}): Run => ({ t, fg, ...more });
export const row = (line: Line, act?: (column: number) => void): Row => (act ? { line, act } : { line });
export const blank = (): Row => ({ line: [] });

export const mark = (t: string, fg?: Color): Run => run(t, fg, { mark: true });

const widthOf = (one: Run) => one.raw ?? visibleWidth(one.t);
export const width = (line: Line): number => line.reduce((sum, one) => sum + widthOf(one), 0);

/** Which side of a change a column is on: what was, or what is, as anything that has no sides. */
export type Side = "was" | "is";

export function sideAt(line: Line, column: number): Side {
	const between = line.findIndex((one) => one.mark === "between");
	return between !== -1 && column < width(line.slice(0, between)) ? "was" : "is";
}

/** From where to where the words of a line go, on one side if it has two. */
export function wordsIn(line: Line, side: Side): { from: number; to: number } {
	const between = line.findIndex((one) => one.mark === "between");
	const isHere = (index: number) => between === -1 || (side === "was" ? index < between : index > between);
	const words = line.map((one, index) => isHere(index) && !one.mark);
	const [first, last] = [words.indexOf(true), words.lastIndexOf(true)];
	return first === -1 ? { from: 0, to: 0 } : { from: width(line.slice(0, first)), to: width(line.slice(0, last + 1)) };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: what ends a background color starts with Esc.
const RESETS = /\x1b\[(?:0|49)?m/g;

export function toText(line: Line, mode: TerminalColorMode): string {
	return line
		.map((one) => {
			if (one.raw !== undefined) {
				if (!one.bg) return one.t;
				// What it resets, it goes back to the color it lies on.
				const under = backgroundAnsi(one.bg, mode);
				return `${under}${one.t.replace(RESETS, (reset) => reset + under)}\x1b[49m`;
			}
			if (one.t === "") return "";
			const { fg, bg, bold, italic, under, strike } = one;
			return styleText(one.t, { fg, bg, bold, italic, underline: under, strikethrough: strike }, mode);
		})
		.join("");
}

/** A line cut to a width, with an ellipsis where it was cut. */
export function cut(line: Line, most: number, mark = "…"): Line {
	if (width(line) <= most) return line;
	const kept: Line = [];
	let room = Math.max(0, most - visibleWidth(mark));
	for (const one of line) {
		const wide = widthOf(one);
		if (wide <= room) {
			kept.push(one);
			room -= wide;
			continue;
		}
		let text = "";
		if (one.raw === undefined) {
			for (const letter of one.t) {
				const next = visibleWidth(letter);
				if (next > room) break;
				text += letter;
				room -= next;
			}
		}
		kept.push({ ...one, raw: undefined, t: `${text.trimEnd()}${mark}` });
		break;
	}
	return kept;
}

/** A line filled up to a width, all of it on a color if one is given. */
export function filled(line: Line, to: number, bg?: Color): Line {
	const kept = cut(line, to);
	const pad = to - width(kept);
	const on = bg ? kept.map((one) => (one.bg ? one : { ...one, bg })) : kept;
	return pad > 0 ? [...on, { t: " ".repeat(pad), bg }] : on;
}

/** A line with something at its right end, which goes first where both do not fit. */
export function spread(left: Line, right: Line, to: number, least = 2): Line {
	const wide = width(right);
	if (wide === 0) return cut(left, to);
	if (width(left) + least + wide <= to) return [...left, run(" ".repeat(to - width(left) - wide)), ...right];
	const room = to - wide - least;
	if (room < 12) return cut(left, to);
	const kept = cut(left, room);
	return [...kept, run(" ".repeat(to - width(kept) - wide)), ...right];
}

/** A part of a line that goes, those of the highest rank first, where there is no room for all. */
export interface Piece {
	line: Line;
	rank: number;
}

/** As many of the pieces at the left and at the right end as there is room for. */
export function fitting<T extends Piece>(left: T[], right: T[], room: number, least = 2): [T[], T[]] {
	let kept = [...left, ...right];
	while (kept.length > 1 && kept.reduce((sum, each) => sum + width(each.line), least) > room) {
		const last = Math.max(...kept.map((each) => each.rank));
		kept = kept.filter((each) => each.rank !== last);
	}
	return [left.filter((each) => kept.includes(each)), right.filter((each) => kept.includes(each))];
}

export function between(left: Piece[], right: Piece[], room: number): Line {
	const [one, other] = fitting(left, right, room);
	return spread(
		one.flatMap((each) => each.line),
		other.flatMap((each) => each.line),
		room,
		0,
	);
}

export interface Button {
	line: Line;
	act?: (() => void) | undefined;
}

/** What can be pressed, one beside the other. */
export function beside(buttons: Button[], gap: Line = [run(" ")]): Required<Row> {
	const line: Line = [];
	const places: { from: number; to: number; act: (() => void) | undefined }[] = [];
	for (const button of buttons) {
		if (line.length > 0) line.push(...gap);
		const from = width(line);
		line.push(...button.line);
		places.push({ from, to: width(line), act: button.act });
	}
	return { line, act: (column) => places.find(({ from, to }) => column >= from && column < to)?.act?.() };
}

/** A line broken between words. */
export function wrapped(line: Line, most: number): Line[] {
	const lines: Line[] = [];
	let current: Line = [];
	let used = 0;
	const push = (one: Run) => {
		const last = current.at(-1);
		if (last && last.fg === one.fg && last.bg === one.bg && last.bold === one.bold && last.italic === one.italic)
			current[current.length - 1] = { ...last, t: last.t + one.t };
		else current.push(one);
		used += visibleWidth(one.t);
	};
	const next = () => {
		lines.push(current);
		current = [];
		used = 0;
	};
	// A word may be made of several runs, as `code`, with its comma after it.
	let word: Line = [];
	const flush = () => {
		const wide = width(word);
		if (wide === 0) return;
		if (used > 0 && used + wide > most) next();
		for (const one of word) push(one);
		word = [];
	};
	for (const one of line) {
		for (const part of one.t.split(/(\s+)/)) {
			if (part === "") continue;
			if (!/^\s+$/.test(part)) {
				word.push({ ...one, t: part });
				continue;
			}
			flush();
			if (used > 0 && used < most) push({ ...one, t: " " });
		}
	}
	flush();
	if (current.length > 0 || lines.length === 0) next();
	return lines;
}

/** Code broken where its room ends, after a space if there is one near, which goes on a little inside its own indent. */
export function folded(line: Line, most: number): Line[] {
	let rest = line.flatMap((one) => [...one.t].map((letter): Run => ({ ...one, t: letter })));
	const indent = Math.max(
		0,
		rest.findIndex((letter) => letter.t !== " "),
	);
	const inside = Math.min(indent + 4, Math.floor(most / 2));
	const lines: Line[] = [];
	do {
		const joined = new Joined();
		if (lines.length > 0) joined.line.push(mark(" ".repeat(inside)));
		let room = most - (lines.length > 0 ? inside : 0);
		let end = 0;
		while (end < rest.length && widthOf(rest[end] as Run) <= room) room -= widthOf(rest[end++] as Run);
		if (end < rest.length) {
			const space = rest.slice(0, end).findLastIndex((letter) => letter.t === " ");
			if (space > end / 2) end = space + 1;
		}
		for (const { t, fg, bg, bold, italic } of rest.slice(0, Math.max(1, end))) joined.add(t, fg, { bg, bold, italic });
		lines.push(joined.line);
		rest = rest.slice(Math.max(1, end));
	} while (rest.length > 0);
	return lines;
}

/** Text whose letters each take a color of their own, joined where they are the same. */
export function lettered(text: string, colorAt: (index: number) => Color, more: Omit<Run, "t" | "fg"> = {}): Line {
	const line: Line = [];
	[...text].forEach((letter, index) => {
		const fg = colorAt(index);
		const last = line.at(-1);
		if (last && last.fg === fg) last.t += letter;
		else line.push({ t: letter, fg, ...more });
	});
	return line;
}

/** Joins runs beside each other that look the same; a space looks like whatever is before it. */
export class Joined {
	readonly line: Line = [];

	add(text: string, fg?: Color, more: Omit<Run, "t" | "fg"> = {}): void {
		const last = this.line.at(-1);
		const same =
			last && last.bg === more.bg && last.bold === more.bold && last.italic === more.italic && last.mark === more.mark;
		if (same && (last.fg === fg || (fg === undefined && text.trim() === "" && !more.bg))) last.t += text;
		else this.line.push(run(text, fg, more));
	}
}

/** How much of a cell a shade covers, and for how many cells the light runs out in it. */
const SHADES = [
	{ shade: "▓", covers: 0.75, cells: 4 },
	{ shade: "▒", covers: 0.5, cells: 5 },
	{ shade: "░", covers: 0.25, cells: 6 },
];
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
		for (const one of filled(line, long)) {
			for (const letter of one.t) {
				const more = { bold: one.bold, italic: one.italic, mark: one.mark };
				joined.add(letter, one.fg, { bg: falls(column / long), ...more });
				column += visibleWidth(letter);
			}
		}
		return [...joined.line, ...tail];
	});
}

const STEPS = 12;

/** Colors between two, in steps, so letters beside each other often share one. */
export function ramp(from: Color, to: Color): (share: number) => Color {
	const colors = Array.from({ length: STEPS + 1 }, (_, step) => mixed(from, to, step / STEPS));
	return (share) => colors[Math.round(Math.min(1, Math.max(0, share)) * STEPS)] as Color;
}

/** A soft band of light that crosses a text again and again. */
export function shimmering(text: string, now: number, from: Color, to: Color, more: Omit<Run, "t" | "fg"> = {}): Line {
	const color = ramp(from, to);
	const letters = [...text].length;
	const band = 5;
	const at = (((now / 1000) * 18) % (letters + 26)) - band;
	return lettered(
		text,
		(index) => {
			const away = Math.abs(index - at);
			return color(away >= band ? 0 : 0.5 * (1 + Math.cos((Math.PI * away) / band)));
		},
		more,
	);
}

/** The last letters of what is being written come out of the dark, the newest darkest. */
export function comingOut(lines: Line[], from: Color, letters = 28): Line[] {
	const last = lines.at(-1);
	if (!last) return lines;
	let left = letters;
	const lit: Line = [];
	for (const one of [...last].reverse()) {
		if (left <= 0 || one.raw !== undefined || !one.fg) {
			lit.unshift(one);
			continue;
		}
		const all = [...one.t];
		const fresh = all.slice(-left);
		const color = ramp(from, one.fg);
		const newest = letters - left;
		const { bg, bold, italic } = one;
		const glowing = lettered(fresh.join(""), (index) => color((newest + fresh.length - 1 - index + 1) / letters), {
			bg,
			bold,
			italic,
		});
		const old = all.slice(0, all.length - fresh.length).join("");
		lit.unshift(...(old ? [{ ...one, t: old }] : []), ...glowing);
		left -= fresh.length;
	}
	return [...lines.slice(0, -1), lit];
}

const KEYWORDS =
	/^(?:const|let|function|return|export|import|from|if|else|new|for|of|type|interface|boolean|number|string|true|false|await|async)$/;

/** Code with its keywords, texts, numbers and comments told apart. */
export function code(text: string, tones: Tones, plain: Color = tones.text): Line {
	const shown = text.replace(/\t/g, "  ");
	const line: Line = [];
	const pattern =
		/(\/\*\*?.*?\*\/|\/\/.*$)|("[^"]*"|'[^']*'|`[^`]*`)|(\b\d[\d_]*\b)|([A-Za-z_$][\w$]*)(\s*\()?|(\s+|.)/g;
	for (const [, comment, string, number, word, call, rest] of shown.matchAll(pattern)) {
		if (comment) line.push(run(comment, tones.muted, { italic: true }));
		else if (string) line.push(run(string, tones.done));
		else if (number) line.push(run(number, tones.asks));
		else if (word) {
			line.push(run(word, KEYWORDS.test(word) ? tones.accent : call ? tones.works : plain));
			if (call) line.push(run(call, plain));
		} else line.push(run(rest ?? "", plain));
	}
	return line;
}

/** Text with the marks of Markdown closed where it is still being written, so none shows for a moment. */
export function closed(text: string): string {
	let whole = text;
	for (const mark of ["`", "**"]) {
		if (whole.split(mark).length % 2 === 1) continue;
		whole = whole.endsWith(mark) ? whole.slice(0, -mark.length) : whole + mark;
	}
	return whole;
}

/** Words with `code` and **strong** ones told apart. */
export function words(text: string, fg: Color, tones: Tones, codeColor: Color = tones.link): Line {
	return closed(text)
		.split(/(`[^`]+`|\*\*[^*]+\*\*)/)
		.filter(Boolean)
		.map((part) =>
			part.startsWith("`") && part.endsWith("`") && part.length > 2
				? run(part.slice(1, -1), codeColor)
				: part.startsWith("**") && part.endsWith("**") && part.length > 4
					? run(part.slice(2, -2), fg, { bold: true })
					: run(part, fg),
		);
}

export type Block =
	| { type: "text"; text: string }
	| { type: "list"; items: string[] }
	| { type: "table"; head: string[]; rows: string[][] }
	| { type: "code"; lang: string; lines: string[] };

/** The blocks of an answer in Markdown, as much of it as is written. */
export function blocksOf(markdown: string): Block[] {
	const blocks: Block[] = [];
	const lines = markdown.split("\n");
	for (let at = 0; at < lines.length; at++) {
		const line = lines[at] ?? "";
		if (line.trim() === "") continue;
		const last = blocks.at(-1);
		if (line.startsWith("```")) {
			const end = lines.findIndex((each, index) => index > at && each.startsWith("```"));
			const inside = lines.slice(at + 1, end === -1 ? undefined : end);
			blocks.push({ type: "code", lang: line.slice(3).trim(), lines: inside });
			at = end === -1 ? lines.length : end;
		} else if (line.startsWith("|")) {
			const cells = line
				.split("|")
				.slice(1, -1)
				.map((cell) => cell.trim());
			if (cells.length === 0 || cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
			if (last?.type === "table" && lines[at - 1]?.startsWith("|")) last.rows.push(cells);
			else blocks.push({ type: "table", head: cells, rows: [] });
		} else if (line.startsWith("- ")) {
			if (last?.type === "list" && lines[at - 1]?.startsWith("- ")) last.items.push(line.slice(2));
			else blocks.push({ type: "list", items: [line.slice(2)] });
		} else if (last?.type === "text" && lines[at - 1]?.trim()) last.text += ` ${line}`;
		else blocks.push({ type: "text", text: line });
	}
	return blocks;
}

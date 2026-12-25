// Lines as runs of text with a style each, which Castro's terminal UI writes with: they are wrapped, cut, filled and lit
// as runs, and turned into escape sequences last. A run knows whether it is a mark, drawn beside the words and not one
// of them, so that a selection takes the words alone.
import {
	backgroundAnsi,
	type Color,
	indexedColor,
	rgbColor,
	styleText,
	type TerminalColorMode,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { asked } from "./tones.ts";

export interface Run {
	t: string;
	fg?: Color;
	bg?: Color;
	bold?: boolean;
	italic?: boolean;
	under?: boolean;
	strike?: boolean;
	/** The address it links to. */
	link?: string;
	/** The width of text that is styled already, as the message editor's. */
	raw?: number;
	/** Drawn beside the words and not one of them, so a selection leaves it out; `between` parts a change's two sides. */
	mark?: true | "between";
}
export type Line = Run[];

/** How a run looks, without its text. */
export type Style = Omit<Run, "t" | "raw">;

/** A line, with what a click on it does, which is told the column. */
export interface Row {
	line: Line;
	act?: (column: number) => void;
}

export const run = (t: string, fg?: Color, more: Omit<Run, "t" | "fg"> = {}): Run => ({ t, fg, ...more });
export const row = (line: Line, act?: (column: number) => void): Row => (act ? { line, act } : { line });
export const blank = (): Row => ({ line: [] });
export const mark = (t: string, fg?: Color): Run => run(t, fg, { mark: true });
/** Text that is styled already. */
export const raw = (t: string, width = visibleWidth(t)): Run => ({ t, raw: width });

const widthOf = (one: Run) => one.raw ?? visibleWidth(one.t);
export const width = (line: Line): number => line.reduce((sum, one) => sum + widthOf(one), 0);
export const textOf = (line: Line): string => line.map((one) => one.t).join("");

/** Which side of a change a column is on: what was, or what is, as anything that has no sides. */
export type Side = "was" | "is";

export function sideAt(line: Line, column: number): Side {
	const between = line.findIndex((one) => one.mark === "between");
	return between !== -1 && column < width(line.slice(0, between)) ? "was" : "is";
}

export interface Span {
	from: number;
	to: number;
}

/** From where to where the words of a line go, on one side if it has two. */
export function wordsIn(line: Line, side: Side): Span {
	const between = line.findIndex((one) => one.mark === "between");
	const isHere = (index: number) => between === -1 || (side === "was" ? index < between : index > between);
	const words = line.map((one, index) => isHere(index) && !one.mark);
	const [first, last] = [words.indexOf(true), words.lastIndexOf(true)];
	return first === -1 ? { from: 0, to: 0 } : { from: width(line.slice(0, first)), to: width(line.slice(0, last + 1)) };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: what ends a background color starts with Esc.
const BACKGROUND_RESETS = /\x1b\[(?:0|49)?m/g;

/** The escape sequences of a line, in the color mode the terminal takes. */
export function toText(line: Line, mode: TerminalColorMode): string {
	let out = "";
	let link: string | undefined;
	for (const one of line) {
		if (one.t === "") continue;
		if (one.link !== link) {
			out += `\x1b]8;;${one.link ?? ""}\x07`;
			link = one.link;
		}
		if (one.raw !== undefined) {
			if (!one.bg) {
				out += one.t;
				continue;
			}
			// What it resets, it goes back to the color it lies on.
			const under = backgroundAnsi(asked(one.bg, mode), mode);
			out += `${under}${one.t.replace(BACKGROUND_RESETS, (reset) => reset + under)}\x1b[49m`;
			continue;
		}
		const { bold, italic, under, strike } = one;
		const [fg, bg] = [one.fg && asked(one.fg, mode), one.bg && asked(one.bg, mode)];
		out += styleText(one.t, { fg, bg, bold, italic, underline: under, strikethrough: strike }, mode);
	}
	return link === undefined ? out : `${out}\x1b]8;;\x07`;
}

/** Applies the numbers of one SGR sequence, as `1;38;2;155;187;245`, to a style. */
function restyled(style: Style, codes: number[]): Style {
	let next = { ...style };
	for (let at = 0; at < codes.length; at++) {
		const code = codes[at] ?? 0;
		if (code === 0) next = next.link ? { link: next.link } : {};
		else if (code === 1) next.bold = true;
		else if (code === 3) next.italic = true;
		else if (code === 4) next.under = true;
		else if (code === 9) next.strike = true;
		else if (code === 22) next.bold = undefined;
		else if (code === 23) next.italic = undefined;
		else if (code === 24) next.under = undefined;
		else if (code === 29) next.strike = undefined;
		else if (code === 39) next.fg = undefined;
		else if (code === 49) next.bg = undefined;
		else if (code >= 30 && code <= 37) next.fg = indexedColor(code - 30);
		else if (code >= 90 && code <= 97) next.fg = indexedColor(code - 82);
		else if (code >= 40 && code <= 47) next.bg = indexedColor(code - 40);
		else if (code >= 100 && code <= 107) next.bg = indexedColor(code - 92);
		else if (code === 38 || code === 48) {
			let color: Color | undefined;
			if (codes[at + 1] === 2) {
				color = rgbColor(codes[at + 2] ?? 0, codes[at + 3] ?? 0, codes[at + 4] ?? 0);
				at += 4;
			} else if (codes[at + 1] === 5) {
				color = indexedColor(codes[at + 2] ?? 0);
				at += 2;
			}
			if (color) next[code === 38 ? "fg" : "bg"] = color;
		}
	}
	return next;
}

const SEQUENCE =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal sequences start with Esc and may end with BEL.
	/\x1b\[([\d;]*)m|\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)|\x1b\[[\d;?]*[@-~]|\x1b[\]_P^][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b./g;

/** The runs of a line that is styled already: its colors, weights and links, without any other sequence in it. */
export function fromText(text: string): Line {
	const line: Line = [];
	let style: Style = {};
	let from = 0;
	const take = (to: number) => {
		if (to > from) line.push({ ...style, t: text.slice(from, to) });
	};
	for (const match of text.matchAll(SEQUENCE)) {
		take(match.index);
		from = match.index + match[0].length;
		if (match[1] !== undefined) style = restyled(style, match[1] === "" ? [0] : match[1].split(";").map(Number));
		else if (match[2] !== undefined) style = { ...style, link: match[2] || undefined };
	}
	take(text.length);
	return line;
}

/** A line cut to a width, with an ellipsis where it was cut. */
export function cut(line: Line, most: number, sign = "…"): Line {
	if (width(line) <= most) return line;
	const kept: Line = [];
	let room = Math.max(0, most - visibleWidth(sign));
	for (const one of line) {
		const wide = widthOf(one);
		if (wide <= room) {
			kept.push(one);
			room -= wide;
			continue;
		}
		const parts = one.raw === undefined ? [one] : fromText(one.t).map((part) => ({ ...part, mark: one.mark }));
		for (const part of parts) {
			let text = "";
			for (const letter of part.t) {
				const next = visibleWidth(letter);
				if (next > room) {
					room = -1;
					break;
				}
				text += letter;
				room -= next;
			}
			if (room < 0) {
				kept.push({ ...part, t: `${text.trimEnd()}${sign}` });
				return kept;
			}
			kept.push(part);
		}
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
	act?: (() => void) | undefined;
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

/** Pieces at both ends of a line, each with what a click on it does. */
export function between(left: Piece[], right: Piece[], room: number): Row {
	const [one, other] = fitting(left, right, room);
	const line = spread(
		one.flatMap((each) => each.line),
		other.flatMap((each) => each.line),
		room,
		0,
	);
	const places: { from: number; to: number; act: (() => void) | undefined }[] = [];
	const put = (pieces: Piece[], start: number) => {
		let from = start;
		for (const { line, act } of pieces) {
			places.push({ from, to: from + width(line), act });
			from += width(line);
		}
	};
	put(one, 0);
	put(other, room - other.reduce((sum, each) => sum + width(each.line), 0));
	if (!places.some(({ act }) => act)) return { line };
	return { line, act: (column) => places.find(({ from, to }) => column >= from && column < to)?.act?.() };
}

const sameStyle = (one: Run, other: Style): boolean =>
	one.raw === undefined &&
	one.fg === other.fg &&
	one.bg === other.bg &&
	one.bold === other.bold &&
	one.italic === other.italic &&
	one.under === other.under &&
	one.strike === other.strike &&
	one.link === other.link &&
	one.mark === other.mark;

/** Joins runs beside each other that look the same; a space looks like whatever is before it. */
export class Joined {
	readonly line: Line = [];

	add(text: string, fg?: Color, more: Omit<Run, "t" | "fg"> = {}): void {
		const last = this.line.at(-1);
		const style = { ...more, fg };
		const isSpace = fg === undefined && text.trim() === "" && !more.bg;
		if (last && sameStyle(last, isSpace ? { ...style, fg: last.fg } : style)) last.t += text;
		else this.line.push({ ...style, t: text });
	}

	put({ t, fg, ...more }: Run): void {
		this.add(t, fg, more);
	}
}

/** A line broken between words, and within one only where it is longer than a line. */
export function wrapped(line: Line, most: number): Line[] {
	if (width(line) <= most) return [line];
	const lines: Line[] = [];
	let current = new Joined();
	let used = 0;
	const push = (one: Run) => {
		current.put(one);
		used += widthOf(one);
	};
	const next = () => {
		const last = current.line.at(-1);
		if (last) last.t = last.t.trimEnd();
		lines.push(current.line);
		current = new Joined();
		used = 0;
	};
	// A word may be made of several runs, as `code`, with its comma after it.
	let word: Line = [];
	const flush = () => {
		const wide = width(word);
		if (wide === 0) return;
		if (used > 0 && used + wide > most) next();
		for (const one of word) {
			if (used + widthOf(one) <= most) {
				push(one);
				continue;
			}
			for (const letter of one.t) {
				if (used > 0 && used + visibleWidth(letter) > most) next();
				push({ ...one, t: letter });
			}
		}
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
			// As wide as it was, as the air between a name and what is said of it.
			if (used > 0 && used < most) push({ ...one, t: part.replace(/[^ ]+/g, " ").slice(0, most - used) });
		}
	}
	flush();
	if (current.line.length > 0 || lines.length === 0) next();
	return lines;
}

/** How far inside its own indent what is folded goes on. */
const INSIDE = 4;
/** The last letter of what stands between two commands: `;`, `|`, `||` and `&&`. */
const BETWEEN_COMMANDS = [";", "|", "&"];

/**
 * Code broken where its room ends, after a space if there is one near, which goes on a little inside its own indent.
 * Shell commands are broken between two of them where that leaves a line at least half full.
 */
export function folded(line: Line, most: number, { isShell = false } = {}): Line[] {
	if (width(line) <= most) return [line];
	let rest = line.flatMap((one) => [...one.t].map((letter): Run => ({ ...one, t: letter })));
	const indent = Math.max(
		0,
		rest.findIndex((letter) => letter.t !== " "),
	);
	const inside = Math.min(indent + INSIDE, Math.floor(most / 2));
	const lines: Line[] = [];
	do {
		const joined = new Joined();
		if (lines.length > 0) joined.line.push(mark(" ".repeat(inside)));
		let room = most - (lines.length > 0 ? inside : 0);
		let end = 0;
		while (end < rest.length && widthOf(rest[end] as Run) <= room) room -= widthOf(rest[end++] as Run);
		if (end < rest.length) {
			const here = rest.slice(0, end);
			const space = here.findLastIndex((letter) => letter.t === " ");
			const between = isShell
				? here.findLastIndex((letter, at) => letter.t === " " && BETWEEN_COMMANDS.includes(here[at - 1]?.t ?? ""))
				: -1;
			if (between > end / 2) end = between + 1;
			else if (space > end / 2) end = space + 1;
		}
		for (const letter of rest.slice(0, Math.max(1, end))) joined.put(letter);
		lines.push(joined.line);
		rest = rest.slice(Math.max(1, end));
	} while (rest.length > 0);
	return lines;
}

/**
 * Folded lines with what is said after them, each thing of it whole: at the end of the last line where it has room, and
 * else on a line of its own, as far inside as the rest goes on.
 */
export function followed(lines: readonly Line[], says: readonly Line[], most: number): Line[] {
	const all = [...lines];
	for (const said of says) {
		// What was folded after a space ends in it.
		const last = all.at(-1)?.map((one, at, { length }) => (at === length - 1 ? { ...one, t: one.t.trimEnd() } : one));
		if (last && width(last) + 2 + width(said) <= most) {
			all[all.length - 1] = [...last, run("  "), ...said];
			continue;
		}
		const inside = Math.min(INSIDE, Math.floor(most / 2));
		all.push(...wrapped(said, most - inside).map((line) => [mark(" ".repeat(inside)), ...line]));
	}
	return all;
}

/** Tabs and other control characters as what they show, so a line is as wide as it says. */
export function plain(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters it takes out.
	return text.replace(/\t/g, "  ").replace(/[\x00-\x1f\x7f]/g, "");
}

/** Text with the marks of Markdown closed where it is still being written, so none shows for a moment. */
export function closed(text: string): string {
	let whole = text;
	for (const sign of ["`", "**"]) {
		if (whole.split(sign).length % 2 === 1) continue;
		whole = whole.endsWith(sign) ? whole.slice(0, -sign.length) : whole + sign;
	}
	return whole;
}

/** Words with `code` and **strong** ones told apart. */
export function words(text: string, fg: Color, codeColor: Color = fg): Line {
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

/** The rows, as the lines a component gives pi. */
export function textLines(rows: readonly Row[], width: number, mode: TerminalColorMode): string[] {
	return rows.map(({ line }) => toText(cut(line, width), mode));
}

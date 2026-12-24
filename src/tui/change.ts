// A change to a file, drawn as lines: what was beside what is where both fit, or else one below the other. Lines stand
// beside the ones they became, by how alike they are, and the words that changed inside such a line are lit.
import { type Color, visibleWidth } from "@earendil-works/pi-tui";
import { cut, folded, type Line, mark, plain, type Run, run, type Span, width } from "./ink.ts";
import { mixed, type Tones } from "./tones.ts";

/** A line of a change: one that stayed, came or went, or a gap where lines that stayed are left out. */
export interface DiffLine {
	kind: " " | "+" | "-" | "gap";
	/** Its number before the change and after it, where it has one. */
	was?: number;
	is?: number;
	text: string;
}

/** With this much room, in a pane of 160 columns, two sides stand beside each other even if a long line has to break. */
const PLENTY = 154;
/** What the thread between two sides takes with the air around it. */
const GAP = 6;
/** How alike two lines have to be for one to be what the other became, from 0 to 1. */
const ALIKE = 0.5;
/** How many pairs of lines are compared at most, which bounds how long a large change takes; past it, order decides. */
const MOST_COMPARED = 40_000;

/**
 * The lines of pi's display diff, as `+12 text`, `-12 text` and ` 12 text`, whose lines that stayed have the numbers
 * they had before the change, with `...` where some are left out.
 */
export function parseDiff(diff: string): DiffLine[] {
	const lines: DiffLine[] = [];
	// How many more lines came than went so far, by which one that stayed has moved.
	let grown = 0;
	for (const line of diff.split("\n")) {
		const [, sign, digits, text = ""] = /^([+\- ])(\s*\d*) ?(.*)$/s.exec(line) ?? [];
		const number = Number(digits);
		if (sign === undefined) continue;
		if (digits?.trim() === "") {
			if (text.trim() === "..." || line.trim() === "...") lines.push({ kind: "gap", text: "" });
			continue;
		}
		if (sign === "+") {
			lines.push({ kind: "+", is: number, text });
			grown++;
		} else if (sign === "-") {
			lines.push({ kind: "-", was: number, text });
			grown--;
		} else lines.push({ kind: " ", was: number, is: number + grown, text });
	}
	return lines;
}

/** How many lines came, and how many went. */
export function counted(diff: readonly DiffLine[]): { added: number; removed: number } {
	const count = (kind: string) => diff.filter((line) => line.kind === kind).length;
	return { added: count("+"), removed: count("-") };
}

/** The parts of two lines that differ, in the text of each. */
interface Changed {
	was: Span[];
	is: Span[];
}

/** What was and what is, where one of them may be nothing; where one became the other, with what changed in it. */
interface Pair {
	was?: DiffLine | undefined;
	is?: DiffLine | undefined;
	changed?: Changed;
}

export interface Drawing {
	tones: Tones;
	/** How wide it may be, and how many lines tall. */
	room: number;
	most?: number;
	/** The color of the thread between both sides, by how far down it is. */
	thread: (share: number) => Color;
	/** Colors the lines of code of what is; plain where there is none. */
	highlight?: (code: string[]) => Line[];
	/** What says that some lines are left out. */
	more?: (count: number) => string;
}

const pieces = (text: string): string[] => text.match(/\w+|[^\s\w]/g) ?? [];

function counts(text: string): { all: number; of: Map<string, number> } {
	const of = new Map<string, number>();
	const each = pieces(text);
	for (const piece of each) of.set(piece, (of.get(piece) ?? 0) + 1);
	return { all: each.length, of };
}

/** How much of two lines is the same words and signs. */
function likeness(one: ReturnType<typeof counts>, other: ReturnType<typeof counts>): number {
	const all = one.all + other.all;
	if (all === 0) return 1;
	let same = 0;
	for (const [piece, times] of one.of) same += Math.min(times, other.of.get(piece) ?? 0);
	return (2 * same) / all;
}

/** The parts of two lines that differ, by the words both have in the same order. */
function differing(was: string, is: string): Changed {
	const parts = (text: string) => text.match(/\s+|\w+|[^\s\w]/g) ?? [];
	const [one, other] = [parts(was), parts(is)];
	if (one.length * other.length > MOST_COMPARED) return { was: [], is: [] };
	const best = Array.from({ length: one.length + 1 }, () => new Uint16Array(other.length + 1));
	for (let a = one.length - 1; a >= 0; a--)
		for (let b = other.length - 1; b >= 0; b--)
			(best[a] as Uint16Array)[b] =
				one[a] === other[b] ? (best[a + 1]?.[b + 1] ?? 0) + 1 : Math.max(best[a + 1]?.[b] ?? 0, best[a]?.[b + 1] ?? 0);
	const spans: Changed = { was: [], is: [] };
	const add = (side: Span[], from: number, text: string) => {
		const last = side.at(-1);
		if (last?.to === from) last.to += text.length;
		else side.push({ from, to: from + text.length });
	};
	let [a, b, atWas, atIs] = [0, 0, 0, 0];
	while (a < one.length || b < other.length) {
		if (a < one.length && b < other.length && one[a] === other[b]) {
			atWas += (one[a++] as string).length;
			atIs += (other[b++] as string).length;
		} else if (b === other.length || (a < one.length && (best[a + 1]?.[b] ?? 0) >= (best[a]?.[b + 1] ?? 0))) {
			add(spans.was, atWas, one[a] as string);
			atWas += (one[a++] as string).length;
		} else {
			add(spans.is, atIs, other[b] as string);
			atIs += (other[b++] as string).length;
		}
	}
	return { was: seen(was, spans.was), is: seen(is, spans.is) };
}

/** The parts of a line that are seen to have changed: words, with the air between two of them. */
function seen(text: string, spans: Span[]): Span[] {
	const isAir = (from: number, to: number) => text.slice(from, to).trim() === "";
	const joined: Span[] = [];
	for (const span of spans) {
		if (isAir(span.from, span.to)) continue;
		const last = joined.at(-1);
		if (last && isAir(last.to, span.from)) last.to = span.to;
		else joined.push({ ...span });
	}
	return joined;
}

const shownText = (line: DiffLine): string => plain(line.text);

/** Lines beside the ones they became, in the order both have. What has none like it stands beside what came instead. */
function paired(was: DiffLine[], is: DiffLine[]): Pair[] {
	if (was.length * is.length > MOST_COMPARED)
		return Array.from({ length: Math.max(was.length, is.length) }, (_, at) => ({ was: was[at], is: is[at] }));
	const [before, after] = [was, is].map((lines) => lines.map((line) => counts(line.text)));
	const alike = before?.map((one) => after?.map((other) => likeness(one, other)) ?? []) ?? [];
	// How alike all that is left from a line of each on can be made.
	const best = Array.from({ length: was.length + 1 }, () => new Array<number>(is.length + 1).fill(0));
	const from = (one: number, other: number) => best[one]?.[other] ?? 0;
	const both = (one: number, other: number) => {
		const score = alike[one]?.[other] ?? 0;
		return score >= ALIKE ? score + from(one + 1, other + 1) : 0;
	};
	for (let one = was.length - 1; one >= 0; one--)
		for (let other = is.length - 1; other >= 0; other--)
			(best[one] as number[])[other] = Math.max(both(one, other), from(one + 1, other), from(one, other + 1));

	const pairs: Pair[] = [];
	let [gone, come]: [DiffLine[], DiffLine[]] = [[], []];
	const settle = () => {
		for (let at = 0; at < Math.max(gone.length, come.length); at++) pairs.push({ was: gone[at], is: come[at] });
		[gone, come] = [[], []];
	};
	let [one, other] = [0, 0];
	while (one < was.length || other < is.length) {
		if (one < was.length && other < is.length && from(one, other) > 0 && from(one, other) === both(one, other)) {
			settle();
			const [old, fresh] = [was[one++] as DiffLine, is[other++] as DiffLine];
			pairs.push({ was: old, is: fresh, changed: differing(shownText(old), shownText(fresh)) });
		} else if (one < was.length && (other === is.length || from(one, other) === from(one + 1, other)))
			gone.push(was[one++] as DiffLine);
		else come.push(is[other++] as DiffLine);
	}
	settle();
	return pairs;
}

/** The pairs of a change, by the runs of lines that went and came between those that stayed. */
export function pairsOf(diff: readonly DiffLine[]): Pair[][] {
	const runs: Pair[][] = [];
	let [was, is]: [DiffLine[], DiffLine[]] = [[], []];
	const settle = () => {
		if (was.length + is.length > 0) runs.push(paired(was, is));
		[was, is] = [[], []];
	};
	for (const line of diff) {
		if (line.kind === "-") was.push(line);
		else if (line.kind === "+") is.push(line);
		else {
			settle();
			runs.push([{ was: line, is: line }]);
		}
	}
	settle();
	return runs;
}

/** A change without the gaps before its first line and after its last, which say nothing. */
function trimmed(diff: readonly DiffLine[]): readonly DiffLine[] {
	const isLine = (line: DiffLine) => line.kind !== "gap";
	return diff.slice(Math.max(0, diff.findIndex(isLine)), diff.findLastIndex(isLine) + 1);
}

/** Runs with some parts of their text lying on a color, and in an ink of their own if one is given. */
function lit(line: Line, spans: readonly Span[], style: { bg: Color; fg?: Color }): Line {
	if (spans.length === 0) return line;
	let at = 0;
	return line.flatMap((one): Run[] => {
		const [from, to] = [at, at + one.t.length];
		at = to;
		const parts: Run[] = [];
		let place = from;
		for (const span of spans) {
			const [start, end] = [Math.max(place, span.from), Math.min(to, span.to)];
			if (end <= start) continue;
			if (start > place) parts.push({ ...one, t: one.t.slice(place - from, start - from) });
			parts.push({ ...one, ...style, t: one.t.slice(start - from, end - from) });
			place = end;
		}
		if (place < to) parts.push({ ...one, t: one.t.slice(place - from) });
		return parts;
	});
}

/** Draws the lines of a change, each behind its sign and its number. */
class Drawn {
	readonly #tones: Tones;
	/** What a line's sign and number take. */
	readonly margin: number;
	readonly #digits: number;
	readonly #code = new Map<DiffLine, Line>();

	constructor(diff: readonly DiffLine[], { tones, highlight }: Drawing) {
		this.#tones = tones;
		const largest = Math.max(0, ...diff.map((line) => Math.max(line.was ?? 0, line.is ?? 0)));
		this.#digits = Math.max(3, String(largest).length);
		this.margin = this.#digits + 4;
		if (!highlight) return;
		// What is between two gaps is colored as one, so a comment or a text of several lines is known as one.
		let block: DiffLine[] = [];
		const settle = () => {
			if (block.some((line) => line.kind === "+")) {
				const colored = highlight(block.map(shownText));
				block.forEach((line, at) => {
					const code = colored[at];
					if (line.kind === "+" && code) this.#code.set(line, code);
				});
			}
			block = [];
		};
		for (const line of diff) {
			if (line.kind === "gap") settle();
			else if (line.kind !== "-") block.push(line);
		}
		settle();
	}

	/** A line on one side. One that changed is never cut, but goes on below. */
	line(line: DiffLine, room: number, side: "was" | "is", changed: readonly Span[] = []): Line[] {
		const { line: hair, faint, done, failed, ground } = this.#tones;
		if (line.kind === "gap") return [[mark(`${" ".repeat(this.#digits + 1)}⋯`, hair)]];
		const [sign, ink] = line.kind === "+" ? ["+", done] : line.kind === "-" ? ["−", failed] : [" ", faint];
		const plainInk = line.kind === "-" ? mixed(failed, ground, 0.38) : line.kind === "+" ? this.#tones.text : faint;
		const text = this.#code.get(line) ?? [run(shownText(line), plainInk)];
		const wide = Math.max(1, room - this.margin);
		// The rest of a line that went is dimmed, but not the words that changed, which are what you look for.
		const light =
			line.kind === "-" ? { bg: mixed(ground, failed, 0.2), fg: failed } : { bg: mixed(ground, done, 0.26) };
		const parts = line.kind === " " ? [cut(text, wide)] : folded(lit(text, changed, light), wide);
		const number = String((side === "was" ? line.was : line.is) ?? "").padStart(this.#digits);
		return parts.map((part, index) =>
			index === 0
				? [mark(`${sign} `, ink), mark(`${number}  `, faint), ...part]
				: [mark(" ".repeat(this.margin)), ...part],
		);
	}
}

/** Both sides beside each other, if there is something to compare and room for it. */
function beside(pairs: Pair[], drawn: Drawn, { room, thread }: Drawing): Line[] | undefined {
	if (!pairs.some(({ was, is }) => was?.kind === "-" && is?.kind === "+")) return undefined;
	const widest = (lines: (DiffLine | undefined)[]) =>
		drawn.margin + lines.reduce((most, line) => Math.max(most, line ? visibleWidth(shownText(line)) : 0), 0);
	const needs = { was: widest(pairs.map((pair) => pair.was)), is: widest(pairs.map((pair) => pair.is)) };
	const all = room - GAP;
	if (needs.was + needs.is > all && room < PLENTY) return undefined;
	// Each side gets what it needs, so short lines stand close to each other, and a long one may take from the other.
	const left = Math.min(needs.was, Math.max(Math.floor(all / 2), all - needs.is));
	const rows = pairs.flatMap(({ was, is, changed }) => {
		const old = was ? drawn.line(was, left, "was", changed?.was) : [];
		const fresh = is ? drawn.line(is, all - left, "is", changed?.is) : [];
		return Array.from({ length: Math.max(old.length, fresh.length) }, (_, at) => [old[at] ?? [], fresh[at] ?? []]);
	});
	return rows.map(([old = [], fresh = []], index) => [
		...old,
		mark(" ".repeat(Math.max(0, left + 3 - width(old)))),
		run("│", thread(index / Math.max(1, rows.length - 1)), { mark: "between" }),
		mark("  "),
		...fresh,
	]);
}

export interface ChangeLines {
	lines: Line[];
	/** Whether both sides stand beside each other. */
	isBeside: boolean;
	/** How many lines are left out. */
	hidden: number;
}

/** The lines of a change, of which the last tells how many are left out if there are more than it may have. */
export function changeLines(change: readonly DiffLine[], drawing: Drawing): ChangeLines {
	const { tones, room, most = Number.POSITIVE_INFINITY, more = (count: number) => `${count} more lines` } = drawing;
	const diff = trimmed(change);
	const drawn = new Drawn(diff, drawing);
	const runs = pairsOf(diff);
	const two = beside(runs.flat(), drawn, drawing);
	const lines =
		two ??
		runs.flatMap((pairs) => {
			const [first] = pairs;
			if (first?.was && first.was === first.is) return drawn.line(first.was, room, "is");
			const side = (which: "was" | "is") =>
				pairs.flatMap((pair) => {
					const line = pair[which];
					return line ? drawn.line(line, room, which, pair.changed?.[which]) : [];
				});
			return [...side("was"), ...side("is")];
		});
	// To say that one more line is hidden takes as much room as the line.
	if (lines.length <= most + 1) return { lines, isBeside: two !== undefined, hidden: 0 };
	const hidden = lines.length - most;
	return {
		lines: [...lines.slice(0, most), [mark(`${" ".repeat(drawn.margin)}${more(hidden)}`, tones.faint)]],
		isBeside: two !== undefined,
		hidden,
	};
}

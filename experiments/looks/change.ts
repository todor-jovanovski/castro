// A change, drawn as lines: what was beside what is where both fit, or else one below the other.
import { type Color, visibleWidth } from "@earendil-works/pi-tui";
import { code, cut, folded, type Line, mark, run, width } from "./ink.ts";
import type { Diff } from "./session.ts";
import { mixed, type Tones } from "./tones.ts";

/** With this much room, in a pane of 160 columns, two sides stand beside each other even if a long line has to break. */
const PLENTY = 154;
/** What a line's sign and number take, and what the thread between two sides takes with the air around it. */
const MARGIN = 7;
const GAP = 6;
/** How alike two lines have to be for one to be what the other became, from 0 to 1. */
const ALIKE = 0.5;

/** What was and what is, where one of them may be nothing. */
interface Pair {
	was?: Diff | undefined;
	is?: Diff | undefined;
}

export interface Drawing {
	tones: Tones;
	/** How wide it may be, and how many lines tall. */
	room: number;
	most?: number;
	/** The color of the thread between both sides, by how far down it is. */
	thread: (share: number) => Color;
}

const shown = (line: Diff): string => line.text.replace(/\t/g, "  ");

/** A line of a change behind its sign and its number. One that changed is never cut, but goes on below. */
function lineOf(line: Diff, tones: Tones, room: number): Line[] {
	const [sign, ink] =
		line.kind === "+" ? ["+", tones.done] : line.kind === "-" ? ["−", tones.failed] : [" ", tones.faint];
	const gone = mixed(tones.failed, tones.ground, 0.38);
	const text = line.kind === "+" ? code(line.text, tones) : [run(shown(line), line.kind === "-" ? gone : tones.faint)];
	const parts = line.kind === " " ? [cut(text, room - MARGIN)] : folded(text, room - MARGIN);
	return parts.map((part, index) =>
		index === 0
			? [mark(`${sign} `, ink), mark(`${String(line.number ?? "").padStart(3)}  `, tones.faint), ...part]
			: [mark(" ".repeat(MARGIN)), ...part],
	);
}

/** How much of two lines is the same words and signs. */
function likeness(one: string, other: string): number {
	const pieces = (text: string): string[] => text.match(/\w+|[^\s\w]/g) ?? [];
	const [mine, left] = [pieces(one), pieces(other)];
	const all = mine.length + left.length;
	if (all === 0) return 1;
	let same = 0;
	for (const piece of mine) {
		const at = left.indexOf(piece);
		if (at === -1) continue;
		left.splice(at, 1);
		same++;
	}
	return (2 * same) / all;
}

/** Lines beside the ones they became, in the order both have. What has none like it stands beside what came instead. */
function paired(was: Diff[], is: Diff[]): Pair[] {
	const alike = was.map((one) => is.map((other) => likeness(one.text, other.text)));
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
	let [old, fresh]: [Diff[], Diff[]] = [[], []];
	const settle = () => {
		for (let at = 0; at < Math.max(old.length, fresh.length); at++) pairs.push({ was: old[at], is: fresh[at] });
		[old, fresh] = [[], []];
	};
	let [one, other] = [0, 0];
	while (one < was.length || other < is.length) {
		if (one < was.length && other < is.length && from(one, other) > 0 && from(one, other) === both(one, other)) {
			settle();
			pairs.push({ was: was[one++], is: is[other++] });
		} else if (one < was.length && (other === is.length || from(one, other) === from(one + 1, other)))
			old.push(was[one++] as Diff);
		else fresh.push(is[other++] as Diff);
	}
	settle();
	return pairs;
}

function pairsOf(diff: Diff[]): Pair[] {
	const pairs: Pair[] = [];
	let [was, is]: [Diff[], Diff[]] = [[], []];
	// A line that stayed has the number it has now; before the change it had one less for every line that came.
	let grown = 0;
	const settle = () => {
		pairs.push(...paired(was, is));
		grown += is.length - was.length;
		[was, is] = [[], []];
	};
	for (const line of diff) {
		if (line.kind === "-") was.push(line);
		else if (line.kind === "+") is.push(line);
		else {
			settle();
			pairs.push({ was: line.number === undefined ? line : { ...line, number: line.number - grown }, is: line });
		}
	}
	settle();
	return pairs;
}

/** Both sides beside each other, if there is something to compare and room for it. */
function beside(diff: Diff[], { tones, room, thread }: Drawing): Line[] | undefined {
	const pairs = pairsOf(diff);
	if (!pairs.some(({ was, is }) => was?.kind === "-" && is?.kind === "+")) return undefined;
	const widest = (lines: (Diff | undefined)[]) =>
		MARGIN + Math.max(...lines.map((line) => (line ? visibleWidth(shown(line)) : 0)));
	const needs = { was: widest(pairs.map((pair) => pair.was)), is: widest(pairs.map((pair) => pair.is)) };
	const all = room - GAP;
	if (needs.was + needs.is > all && room < PLENTY) return undefined;
	// Each side gets what it needs, so short lines stand close to each other, and a long one may take from the other.
	const left = Math.min(needs.was, Math.max(Math.floor(all / 2), all - needs.is));
	const rows = pairs.flatMap(({ was, is }) => {
		const old = was ? lineOf(was, tones, left) : [];
		const fresh = is ? lineOf(is, tones, all - left) : [];
		return Array.from({ length: Math.max(old.length, fresh.length) }, (_, at) => [old[at] ?? [], fresh[at] ?? []]);
	});
	return rows.map(([old = [], fresh = []], index) => [
		...old,
		mark(" ".repeat(left + 3 - width(old))),
		run("│", thread(index / Math.max(1, rows.length - 1)), { mark: "between" }),
		mark("  "),
		...fresh,
	]);
}

/** The lines of a change, of which the last tells how many are left out if there are more than it may have. */
export function changeLines(diff: Diff[], drawing: Drawing): Line[] {
	const { tones, room, most = Number.POSITIVE_INFINITY } = drawing;
	const lines = beside(diff, drawing) ?? diff.flatMap((line) => lineOf(line, tones, room));
	// To say that one more line is hidden takes as much room as the line.
	if (lines.length <= most + 1) return lines;
	return [...lines.slice(0, most), [mark(`${" ".repeat(MARGIN)}${lines.length - most} more lines  ⌃O`, tones.faint)]];
}

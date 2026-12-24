// The hollow you write into, choose from and answer in: a thin round frame with labels set into its edge. Everything of
// Castro's that is not the transcript lies in one, so there is one place to look for what takes your keys.
import { type Color, type TuiMouseEvent, type TuiMouseEventResult, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { cut, filled, Joined, type Line, mark, type Row, raw, row, run, textLines, width } from "./ink.ts";
import { mixed, type Paint, type Tones } from "./tones.ts";

export interface Hollow {
	left?: Line;
	right?: Line;
	below?: Line;
	belowRight?: Line;
	body: Row[];
	/** The edge's color at a place along it: from the upper left corner clockwise, as a share of the way round. */
	edge: (around: number) => Color;
}

/** What the frame takes at each side: its line and the air inside it. */
export const HOLLOW_SIDE = 2;
/** What a label set into the edge takes besides its words, and what the edge itself needs. */
const LABEL = 2;
const EDGE = 5;
/** The most lines something said takes in a sheet too narrow for it at its edge. */
const MOST_NOTES = 3;
/** The most steps a turn of the wheel goes in a list. */
const MOST_STEPS = 3;

/** The rows of a hollow so wide, whose rows are told columns inside it. */
export function hollow(
	wide: number,
	{ left = [], right = [], below = [], belowRight = [], body, edge }: Hollow,
): Row[] {
	const inner = Math.max(1, wide - 2 * HOLLOW_SIDE);
	const round = 2 * wide + 2 * body.length;
	const above = (column: number) => column / round;
	const beneath = (column: number) => (wide + body.length + (wide - column)) / round;
	const side = (start: string, one: Line, other: Line, end: string, place: (column: number) => number): Line => {
		const label = (line: Line) => (width(line) > 0 ? [run(" "), ...line, run(" ")] : []);
		const room = Math.max(0, wide - 4);
		const far = label(other);
		// The label at the right goes first where both do not fit, and the one at the left is cut to what is left.
		const near = cut(label(one), width(label(one)) + 1 + width(far) <= room ? room : Math.max(0, room - 1));
		const shown = width(near) + width(far) + 1 <= room ? far : [];
		const rule = room - width(near) - width(shown);
		const from = 2 + width(near);
		// Beside each other, what has the same color is one piece, as nearly all of the edge is.
		const drawn = new Joined();
		for (let at = 0; at < rule; at += 2) drawn.add("─".repeat(Math.min(2, rule - at)), edge(place(from + at)));
		return [
			run(`${start}─`, edge(place(0))),
			...near,
			...drawn.line,
			...shown,
			run(`─${end}`, edge(place(wide - 1))),
		].map((one) => ({ ...one, mark: true }));
	};
	return [
		row(side("╭", left, right, "╮", above)),
		...body.map(({ line, act }, index) => {
			const framed: Line = [
				mark("│ ", edge((round - index - 1) / round)),
				...filled(line, inner),
				mark(" │", edge((wide + index) / round)),
			];
			return row(framed, act && ((column) => act(column - HOLLOW_SIDE)));
		}),
		row(side("╰", below, belowRight, "╯", beneath)),
	];
}

export type KeyHint = readonly [key: string, does: string];

/** The keys something takes, each with what it does. */
export function hints(tones: Tones, keys: readonly KeyHint[]): Line {
	return keys.flatMap(([key, does], index) => [
		run(`${index > 0 ? "  " : ""}${key}`, tones.soft),
		run(` ${does}`, tones.muted),
	]);
}

/** Key hints on as many lines as the width needs, breaking only between keys. */
function hintLines(tones: Tones, keys: readonly KeyHint[], most: number): Line[] {
	const lines: KeyHint[][] = [];
	for (const key of keys) {
		const last = lines.at(-1);
		if (last && width(hints(tones, [...last, key])) <= most) last.push(key);
		else lines.push([key]);
	}
	return lines.map((line) => hints(tones, line));
}

/** The first of a row that is chosen, or the same room before one that is not. */
export function chooser(tones: Tones, here: boolean, color: Color = tones.accent): Line {
	return [here ? mark("❯ ", color) : mark("  ")];
}

export interface SheetOptions {
	title: string;
	/** What stands at the right of the title, such as a count, already styled. */
	right?: string;
	keys: readonly KeyHint[];
	/** Something said beside the keys, such as what an action did, already styled. */
	said?: string;
	/** How many rows it may take at most, its frame included. */
	most: number;
	/** The edge's color; that of what you choose from where none is given. */
	edge?: Color;
}

/** A line of a sheet, styled already, with how you go to what it is, if it is something you can go to. */
export type SheetLine = string | { text: string; go?: (() => void) | undefined };

/**
 * A sheet of Castro's over the transcript, as the task list: a hollow with its name and what it counts at the top edge
 * and its keys at the bottom one, or above it where they do not fit there. A click goes to a line, and a second one
 * does what Enter does on it.
 */
export class Sheet {
	#rows: Row[] = [];

	/** Its lines, those within the frame being what `content` draws for a width and at most so many rows. */
	draw(
		paint: Paint,
		wide: number,
		{ title, right = "", keys, said = "", most, edge }: SheetOptions,
		content: (inner: number, room: number) => SheetLine[],
	): string[] {
		const { tones, mode } = paint;
		const inner = Math.max(10, wide - 2 * HOLLOW_SIDE);
		const all = hints(tones, keys);
		const fits = width(all) + (said ? width([raw(said)]) + LABEL : 0) + LABEL + EDGE <= wide;
		const foot = fits ? [] : hintLines(tones, keys, inner);
		const notes = said && !fits ? wrapTextWithAnsi(said, inner).slice(0, MOST_NOTES) : [];
		const room = Math.max(1, most - 2 - foot.length - notes.length);
		const body = content(inner, room)
			.slice(0, room)
			.map((line): Row => {
				const { text, go } = typeof line === "string" ? { text: line, go: undefined } : line;
				return row([raw(text)], go);
			});
		body.push(...notes.map((note) => row([raw(note)])), ...foot.map((line) => row(line)));
		const color = edge ?? mixed(tones.line, tones.accent, 0.35);
		this.#rows = hollow(wide, {
			left: [run(title, tones.text, { bold: true })],
			right: right ? [raw(right)] : [],
			below: fits ? all : [],
			belowRight: fits && said ? [raw(said)] : [],
			body,
			edge: () => color,
		});
		return textLines(this.#rows, wide, mode);
	}

	/** Handles the mouse by the keys it stands for: the wheel for ↑ and ↓, and a second click for Enter, another key or none. */
	handleMouse(event: TuiMouseEvent, press: (key: string) => void, opens = "\r"): TuiMouseEventResult | undefined {
		if (event.type === "wheel") {
			const lines = event.wheelDelta ?? 0;
			for (let step = 0; step < Math.min(MOST_STEPS, Math.abs(lines)); step++) press(lines < 0 ? "\x1b[A" : "\x1b[B");
			return { handled: true };
		}
		const act = this.#rows[event.y]?.act;
		if (!act || event.type !== "click" || event.button !== "left") return undefined;
		act(event.x);
		if (event.clickCount === 2 && opens) press(opens);
		return { handled: true };
	}
}

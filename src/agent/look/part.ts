// The parts of the page: each draws one of pi's components, or something of Castro's between them, as rows. A part is
// drawn again only when what it shows changed, or while something in it moves.
import type { MarkdownOptions } from "@earendil-works/pi-tui";
import { type Line, mark, type Row, row, textLines } from "../../tui/ink.ts";
import { ramp } from "../../tui/light.ts";
import type { Motion } from "../../tui/motion.ts";
import { MEASURE } from "../../tui/prose.ts";
import { mixed, type Paint, type Tones } from "../../tui/tones.ts";
import type { Linker } from "../links.ts";

/** What a part is given to draw with. */
export interface View {
	width: number;
	paint: Paint;
	motion: Motion;
	/** Links file references to their files. */
	link: Linker;
	/** Links them also where they are relative to a folder, or to the one a file is in. */
	linkFrom: (path: string) => Linker;
	/** The key of one of pi's actions, as the signs on it. */
	key: (action: string) => string;
	/** Changes Markdown before it is drawn, as pi's and its extensions' transformers do. */
	transform: (
		kind: "user" | "assistant" | "assistant-thinking" | "custom" | "summary",
		isStreaming: () => boolean,
		source: { messageId?: string; timestamp?: string },
	) => MarkdownOptions["transform"];
	resolveLink: (href: string) => string | undefined;
	showLinkUrls: boolean;
	/** Counts up as what is drawn from pi's theme and settings may have changed. */
	generation: number;
}

export interface Drawn {
	rows: Row[];
	lines: string[];
}

interface Kept extends Drawn {
	width: number;
	paint: Paint;
	generation: number;
	key: string;
	moves: boolean;
	/** Whether what goes on and on rested. */
	isAtRest: boolean;
}

export abstract class Part {
	#kept: Kept | undefined;

	/** What it shows, by which it is drawn again once that changed. */
	protected abstract key(view: View): string;
	protected abstract rows(view: View): Row[];

	/** Whether it is a line that stands close to others like it, with no air between them. */
	get isQuiet(): boolean {
		return false;
	}

	/** Whether it says why the steps after it are taken, which stand right under it. */
	get isHeadline(): boolean {
		return false;
	}

	draw(view: View): Drawn {
		const { width, paint, generation, motion } = view;
		const key = this.key(view);
		const kept = this.#kept;
		const isAtRest = motion.isResting;
		const isSame = kept?.width === width && kept.paint === paint && kept.generation === generation && kept.key === key;
		if (kept && isSame && !kept.moves && kept.isAtRest === isAtRest) return kept;
		const asked = motion.asked;
		const rows = this.rows(view);
		const lines = textLines(rows, width, paint.mode);
		// Lines that came out as they were are the same lines, so what holds them need not be put together again.
		const isStill = kept?.lines.length === lines.length && lines.every((line, at) => line === kept.lines[at]);
		this.#kept = {
			rows,
			lines: isStill && kept ? kept.lines : lines,
			width,
			paint,
			generation,
			key,
			moves: motion.asked !== asked,
			isAtRest,
		};
		return this.#kept;
	}
}

/** What the gutter before the words takes. */
export const GUTTER = 3;

export const marked = (sign: Line, line: Line): Line => [
	mark(" "),
	...sign.map((one) => ({ ...one, mark: true as const })),
	mark(" "),
	...line,
];
export const under = (line: Line, more = 0): Line => [mark(" ".repeat(GUTTER + more)), ...line];
/** How wide prose is on the page. */
export const measure = (width: number): number => Math.max(20, Math.min(width - GUTTER - 2, MEASURE));
export const rowsOf = (lines: readonly Line[], act?: (column: number) => void): Row[] =>
	lines.map((line) => row(line, act));

/** A mark that flashes in a color as something ends, and goes dark. */
export function goneDark(
	{ motion }: View,
	name: string,
	value: unknown,
	flash: Tones["line"],
	rest: Tones["line"],
	ms = 900,
) {
	return ramp(flash, rest)(motion.settled(name, value, ms));
}

/** The thread of what goes on, where the light is at the newest line. */
export const burning = (tones: Tones) => ramp(tones.line, mixed(tones.line, tones.works, 0.7));

export const many = (count: number, name: string, names = `${name}s`): string =>
	`${count.toLocaleString("en-US")} ${count === 1 ? name : names}`;

let next = 1;
/** A name of its own for what moves in a part. */
export const partId = (): number => next++;

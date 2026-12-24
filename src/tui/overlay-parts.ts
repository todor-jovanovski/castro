// Parts Castro's sheets share: a line that asks for some text or a yes, a note that fades, a row of a list with facts at
// its right, and a window onto a list that keeps the selected row in view.
import { decodePrintableKey, Input, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { KeyHint } from "./hollow.ts";
import { type Line, mark, raw, run, spread, toText } from "./ink.ts";
import type { Motion } from "./motion.ts";
import { mixed, type Paint } from "./tones.ts";

const NOTE_MS = 4000;
const FADES_MS = 1200;

/** A line you write into, which shows what belongs in it while it is empty. */
export function fieldOf(paint: () => Paint, placeholder: string): Input {
	const placeholderStyle = (text: string) => paint().fg(paint().tones.faint, text);
	return new Input({ prompt: "", placeholder, placeholderStyle });
}

type Asking =
	| { kind: "text"; label: string; field: Input; submit: (text: string) => void }
	| { kind: "yes"; question: string; yes: () => void };

/** Asks at the end of a sheet for some text, or for a yes, taking the keys while it asks. */
export class Asker {
	#asking: Asking | undefined;

	get asking(): boolean {
		return this.#asking !== undefined;
	}

	/** The keys it takes while it asks, which the sheet names in place of its own. */
	get keys(): KeyHint[] | undefined {
		if (!this.#asking) return undefined;
		return this.#asking.kind === "yes"
			? [
					["y", "yes"],
					["esc", "no"],
				]
			: [
					["↵", "done"],
					["esc", "leave it"],
				];
	}

	text(label: string, initial: string, submit: (text: string) => void): void {
		const field = new Input({ prompt: "", placeholder: "" });
		field.focused = true;
		if (initial) field.setValue(initial);
		this.#asking = { kind: "text", label, field, submit };
	}

	yes(question: string, yes: () => void): void {
		this.#asking = { kind: "yes", question, yes };
	}

	cancel(): void {
		this.#asking = undefined;
	}

	/** Takes a key while asking; says whether it did. */
	handleInput(data: string): boolean {
		const asking = this.#asking;
		if (!asking) return false;
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.#asking = undefined;
			return true;
		}
		if (asking.kind === "yes") {
			const typed = decodePrintableKey(data) ?? data;
			this.#asking = undefined;
			if (typed === "y" || typed === "Y" || matchesKey(data, "enter")) asking.yes();
			return true;
		}
		if (matchesKey(data, "enter")) {
			this.#asking = undefined;
			asking.submit(asking.field.getValue().trim());
			return true;
		}
		asking.field.handleInput(data);
		return true;
	}

	/** The lines it asks with, below a sheet's own. */
	lines(paint: Paint, width: number): string[] {
		const asking = this.#asking;
		if (!asking) return [];
		const { text, muted, asks } = paint.tones;
		if (asking.kind === "yes") return ["", `${paint.fg(asks, "❯")} ${paint.bold(text, asking.question)}`];
		const prompt = `${paint.fg(asks, "❯")} ${paint.fg(muted, asking.label)}  `;
		return ["", prompt + (asking.field.render(Math.max(10, width - visibleWidth(prompt)))[0] ?? "")];
	}
}

/** A line that says what happened, fading out after a few seconds. */
export class Notes {
	readonly #motion: Motion;
	#note: { text: string; at: number; error: boolean } | undefined;

	constructor(motion: Motion) {
		this.#motion = motion;
	}

	say(text: string, error = false): void {
		this.#note = { text, at: this.#motion.now, error };
	}

	/** What it says now, or nothing. */
	text(paint: Paint): string {
		const note = this.#note;
		if (!note) return "";
		const left = NOTE_MS - (this.#motion.now - note.at);
		if (left <= 0) {
			this.#note = undefined;
			return "";
		}
		if (left > FADES_MS) this.#motion.breathe(left - FADES_MS + 1);
		else this.#motion.keep();
		const { line, asks, failed } = paint.tones;
		return paint.fg(mixed(line, note.error ? failed : asks, Math.min(1, left / FADES_MS)), note.text);
	}
}

/** A row of a list: a mark before the one you are on, what it is, and facts at its right, which are styled already. */
export function listRow(paint: Paint, width: number, isHere: boolean, says: Line, facts: string): string {
	const { tones, mode } = paint;
	const left: Line = [isHere ? mark("❯ ", tones.accent) : mark("  "), ...says];
	return toText(spread(left, facts ? [raw(facts)] : [], width), mode);
}

/** A line with something at each end. */
export const twoEnds = ({ mode }: Paint, left: Line, right: Line, width: number): string =>
	toText(spread(left, right, width), mode);

/** The name of what a row is, lit where you are on it. */
export const named = ({ tones }: Paint, text: string, isHere: boolean): Line => [
	run(text, isHere ? tones.text : tones.soft, { bold: isHere }),
];

/** The rows of a list that fit in its room, scrolled so the selected one shows, with the row above it when it can. */
export function scrolled<T>(
	rows: readonly T[],
	selected: number,
	room: number,
	scroll: number,
): { rows: T[]; scroll: number } {
	let top = scroll;
	if (selected !== -1) {
		if (selected - 1 < top) top = Math.max(0, selected - 1);
		if (selected >= top + room) top = selected - room + 1;
	}
	top = Math.max(0, Math.min(top, Math.max(0, rows.length - room)));
	return { rows: rows.slice(top, top + room), scroll: top };
}

// Parts Castro's list overlays share: a line along the foot that asks for some text or a yes, a note that fades, and a
// window onto a list that keeps the selected row in view.
import { decodePrintableKey, Input, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import { noteLines } from "./frame.ts";
import { type Frames, fadeAt } from "./motion.ts";
import type { Paint } from "./palette.ts";

const NOTE_MS = 4000;

type Asking =
	| { kind: "text"; label: string; field: Input; submit: (text: string) => void }
	| { kind: "yes"; question: string; yes: () => void };

/** Asks along an overlay's foot for some text, or for a yes, taking the keys while it asks. */
export class Asker {
	#asking: Asking | undefined;

	get asking(): boolean {
		return this.#asking !== undefined;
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

	/** The lines along the foot while asking. */
	render(paint: Paint, width: number): string[] | undefined {
		const asking = this.#asking;
		if (!asking) return undefined;
		const { text, subtle, muted, foam, gold } = paint.colors;
		if (asking.kind === "yes") {
			return [
				` ${paint.fg(gold, asking.question)}`,
				` ${paint.fg(text, "y")} ${paint.fg(muted, "yes")}  ${paint.fg(text, "esc")} ${paint.fg(muted, "no")}`,
			];
		}
		const prompt = ` ${paint.fg(subtle, asking.label)} ${paint.fg(foam, "›")} `;
		const field = asking.field.render(Math.max(10, width - visibleWidth(prompt)))[0] ?? "";
		return [
			prompt + field,
			` ${paint.fg(text, "enter")} ${paint.fg(muted, "done")}  ${paint.fg(text, "esc")} ${paint.fg(muted, "cancel")}`,
		];
	}
}

/** A line that says what happened, fading out after a few seconds. */
export class Notes {
	readonly #frames: Frames;
	readonly #now: () => number;
	#note: { text: string; at: number; error: boolean } | undefined;

	constructor(frames: Frames, now: () => number) {
		this.#frames = frames;
		this.#now = now;
	}

	say(text: string, error = false): void {
		const now = this.#now();
		this.#note = { text, at: now, error };
		this.#frames.until(now + NOTE_MS);
	}

	/** The note's lines, as many as the width needs, or one empty line, which keeps its place, while there is none. */
	render(paint: Paint, width: number): string[] {
		const note = this.#note;
		const now = this.#now();
		if (!note || now - note.at >= NOTE_MS) return [""];
		const { highlightMed, love, gold } = paint.colors;
		const left = 1 - fadeAt(note.at + NOTE_MS - 1200, 1200, now);
		return noteLines(paint, paint.mix(highlightMed, note.error ? love : gold, left), note.text, width);
	}
}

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

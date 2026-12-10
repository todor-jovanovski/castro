// The dialog of a proposed edit in the agent (docs/phase-3-plan.md step 6): what the edit changes, and your answer to
// it. Enter accepts it, n rejects it with what you say to the agent, e opens it in the editor's diffview, where you
// change it on the right before accepting it, here or there, and Esc stops the turn, as it does while the agent works.
import { type Component, decodePrintableKey, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { framed, keyHints, noteLines, overlayHeader } from "../tui/frame.ts";
import { Asker } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/palette.ts";

/** What you answered: accept the edit as it is now, reject it with what you said, or stop the turn. */
export type EditChoice = { accept: true } | { reject: string } | { stop: true };

export interface ProposedEditViewOptions {
	/** What the dialog asks, such as "Edit src/app.ts?". */
	question: string;
	/** The file's text as the edit makes it now, which changes as you change the edit in the editor. */
	edited: () => string;
	/** The lines that show what a text of the file changes in it. */
	diff: (edited: string) => string[];
	paint: () => Paint;
	requestRender: () => void;
	/** The most rows the dialog takes. */
	height: () => number;
	/** Opens the edit in the editor. */
	openInEditor: () => void;
	done: (choice: EditChoice) => void;
}

/** Rows the dialog takes above and below its diff besides its foot: the header and its rule, the question, and the rule. */
const CHROME = 4;

/** The dialog's keys, which take ↑↓ too while the diff scrolls. */
const KEYS: [string, string][] = [
	["enter", "accept"],
	["n", "reject"],
	["e", "adjust in the editor"],
	["esc", "stop the turn"],
];

export class ProposedEditView implements Component {
	readonly #options: ProposedEditViewOptions;
	readonly #asker = new Asker();
	#scroll = 0;
	#note: { text: string; warning: boolean } | undefined;
	#diff: { edited: string; lines: string[] } | undefined;
	/** The diff's rows at the last render, which a page scrolls by. */
	#room = 3;
	#answered = false;

	constructor(options: ProposedEditViewOptions) {
		this.#options = options;
	}

	invalidate(): void {
		this.#diff = undefined;
	}

	/** Says something along the dialog's foot, such as that the edit is open in the editor. */
	say(text: string, warning = false): void {
		this.#note = { text, warning };
		this.#options.requestRender();
	}

	/** Takes your answer given elsewhere, as in the editor, leaving what you were typing here. */
	answer(choice: EditChoice): void {
		this.#asker.cancel();
		this.#done(choice);
	}

	#done(choice: EditChoice): void {
		if (this.#answered) return;
		this.#answered = true;
		this.#options.done(choice);
	}

	handleInput(data: string): void {
		if (this.#answered) return;
		if (this.#asker.handleInput(data)) {
			this.#options.requestRender();
			return;
		}
		const typed = decodePrintableKey(data) ?? data;
		const page = Math.max(1, this.#room - 1);
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#done({ stop: true });
		else if (matchesKey(data, "enter") || typed === "y") this.#done({ accept: true });
		else if (typed === "n") {
			this.#asker.text("What should the agent do instead? (optional)", "", (reason) => this.#done({ reject: reason }));
		} else if (typed === "e") this.#options.openInEditor();
		else if (matchesKey(data, "up") || typed === "k") this.#scroll -= 1;
		else if (matchesKey(data, "down") || typed === "j") this.#scroll += 1;
		else if (matchesKey(data, "pageUp")) this.#scroll -= page;
		else if (matchesKey(data, "pageDown") || typed === " ") this.#scroll += page;
		else if (matchesKey(data, "home") || typed === "g") this.#scroll = 0;
		else if (matchesKey(data, "end") || typed === "G") this.#scroll = Number.MAX_SAFE_INTEGER;
		this.#options.requestRender();
	}

	#lines(): string[] {
		const edited = this.#options.edited();
		if (this.#diff?.edited !== edited) this.#diff = { edited, lines: this.#options.diff(edited) };
		return this.#diff.lines;
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		return framed(paint, width, (inner) => this.#content(paint, inner));
	}

	#content(paint: Paint, width: number): string[] {
		const { text, muted, gold, highlightMed } = paint.colors;
		const header = overlayHeader(paint, width, "proposed edit");
		const question = ` ${paint.style(this.#options.question, { fg: text, bold: true })}`;
		const lines = this.#lines();
		const note = this.#note ? noteLines(paint, this.#note.warning ? gold : muted, this.#note.text, width) : [];
		const asking = this.#asker.render(paint, width);
		// The diff's rows, around a foot that keeps a row for the note, and the keys, which take ↑↓ too once it scrolls.
		const roomBeside = (keys: string[]) =>
			Math.max(
				3,
				this.#options.height() - 2 - CHROME - Math.max(asking?.length ?? 0, Math.max(1, note.length) + keys.length),
			);
		let keys = keyHints(paint, width, KEYS);
		const scrolls = lines.length > roomBeside(keys);
		if (scrolls) keys = keyHints(paint, width, [...KEYS, ["↑↓", "scroll"]]);
		const room = roomBeside(keys);
		this.#room = room;
		const shown = Math.min(room, Math.max(1, lines.length));
		this.#scroll = Math.max(0, Math.min(this.#scroll, lines.length - shown));
		const body =
			lines.length === 0
				? [` ${paint.fg(muted, "It changes nothing.")}`]
				: lines.slice(this.#scroll, this.#scroll + shown).map((line) => ` ${line}`);
		// Where the diff is scrolled to, on the rule below it, so a note never hides it.
		const at = scrolls ? ` ${this.#scroll + 1}-${this.#scroll + shown} of ${lines.length} ` : "";
		const rule = `${paint.fg(highlightMed, "─".repeat(Math.max(0, width - visibleWidth(at) - (at ? 2 : 0))))}${
			at ? `${paint.fg(muted, at)}${paint.fg(highlightMed, "──")}` : ""
		}`;
		const foot = asking ?? [...note, ...keys];
		return [...header, question, ...body, rule, ...foot].map((line) => truncateToWidth(line, width, ""));
	}
}

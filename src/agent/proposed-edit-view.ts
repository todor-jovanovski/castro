// A proposed edit asks you in the message box's place (the spec's "Edits and review"): what the edit changes, and your
// answer to it, numbered as any answer is. You accept it, open it in Casterm's editor, where you change it before
// accepting it, here or there, or reject it with what you say to the agent; Esc stops the turn, as it does while the
// agent works.
import {
	type Component,
	decodePrintableKey,
	type Focusable,
	type Input,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { changeLines, counted, type DiffLine } from "../tui/change.ts";
import { CHOICE_INDENT, choiceRows } from "../tui/choices.ts";
import { HOLLOW_SIDE, hints, hollow, type KeyHint } from "../tui/hollow.ts";
import { blank, type Line, mark, type Row, raw, row, run, textLines, wrapped } from "../tui/ink.ts";
import { ramp } from "../tui/light.ts";
import { Motion } from "../tui/motion.ts";
import { fieldOf } from "../tui/overlay-parts.ts";
import { mixed, type Paint } from "../tui/tones.ts";

/** What you answered: accept the edit as it is now, reject it with what you said, or stop the turn. */
export type EditChoice = { accept: true } | { reject: string } | { stop: true };

export interface ProposedEditViewOptions {
	/** What it asks, such as "Edit src/app.ts?". */
	question: string;
	/** The file's text as the edit makes it now, which changes as you change the edit in the editor. */
	edited: () => string;
	/** What a text of the file changes in it. */
	change: (edited: string) => DiffLine[];
	/** Colors lines of the file's code. */
	highlight?: (code: string[]) => Line[];
	paint: () => Paint;
	requestRender: () => void;
	/** The most rows it takes. */
	height: () => number;
	/** Opens the edit in the editor, where there is one. */
	openInEditor?: () => void;
	done: (choice: EditChoice) => void;
}

type Answer = "accept" | "change" | "reject";

const LABELS: Record<Answer, string> = {
	accept: "Accept it",
	change: "Change it in the editor first",
	reject: "Reject it, and say what to do instead",
};
/** The keys that give an answer beside its number. */
const LETTERS: Record<string, Answer> = { y: "accept", e: "change", n: "reject" };

/** The fewest rows of the change that show, however small the terminal is. */
const LEAST_LINES = 3;

export class ProposedEditView implements Component, Focusable {
	/** It draws a frame of its own, so none is drawn around it. */
	readonly hasFrame = true;
	focused = false;
	readonly #options: ProposedEditViewOptions;
	readonly #motion: Motion;
	readonly #answers: Answer[];
	#rows: Row[] = [];
	#at = 0;
	/** What you tell the agent to do instead, while you write it. */
	#reason: Input | undefined;
	#scroll = 0;
	/** The change's lines that showed last, which a page scrolls by. */
	#room = LEAST_LINES;
	#note: { text: string; isWarning: boolean } | undefined;
	#drawn: { edited: string; width: number; paint: Paint; diff: DiffLine[]; lines: Line[] } | undefined;
	#answered = false;

	constructor(options: ProposedEditViewOptions) {
		this.#options = options;
		this.#answers = options.openInEditor ? ["accept", "change", "reject"] : ["accept", "reject"];
		this.#motion = new Motion(options.requestRender);
	}

	dispose(): void {
		this.#motion.dispose();
	}

	invalidate(): void {
		this.#drawn = undefined;
	}

	/** Says something below the answers, such as that the edit is open in the editor. */
	say(text: string, isWarning = false): void {
		this.#note = { text, isWarning };
		this.#options.requestRender();
	}

	/** Takes your answer given elsewhere, as in the editor, leaving what you were typing here. */
	answer(choice: EditChoice): void {
		this.#reason = undefined;
		this.#done(choice);
	}

	#done(choice: EditChoice): void {
		if (this.#answered) return;
		this.#answered = true;
		this.#options.done(choice);
	}

	#take(answer: Answer | undefined): void {
		if (!answer || !this.#answers.includes(answer)) return;
		if (answer === "accept") this.#done({ accept: true });
		else if (answer === "change") {
			// Once it is changed there, accepting it is what is left to do.
			this.#at = 0;
			this.#options.openInEditor?.();
		} else {
			this.#at = this.#answers.indexOf("reject");
			this.#reason ??= fieldOf(this.#options.paint, "What should the agent do instead? (optional)");
		}
	}

	#write(reason: Input, data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#reason = undefined;
		else if (matchesKey(data, "enter")) this.#done({ reject: reason.getValue().trim() });
		else reason.handleInput(data);
	}

	handleInput(data: string): void {
		if (this.#answered) return;
		this.#motion.touch();
		if (this.#reason) this.#write(this.#reason, data);
		else this.#press(data);
		this.#options.requestRender();
	}

	#press(data: string): void {
		const typed = decodePrintableKey(data) ?? data;
		const page = Math.max(1, this.#room - 1);
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#done({ stop: true });
		else if (matchesKey(data, "enter")) this.#take(this.#answers[this.#at]);
		else if (/^[1-9]$/.test(typed)) this.#take(this.#answers[Number(typed) - 1]);
		else if (LETTERS[typed]) this.#take(LETTERS[typed]);
		else if (matchesKey(data, "up")) this.#at = Math.max(0, this.#at - 1);
		else if (matchesKey(data, "down")) this.#at = Math.min(this.#answers.length - 1, this.#at + 1);
		else if (typed === "k") this.#scroll -= 1;
		else if (typed === "j") this.#scroll += 1;
		else if (matchesKey(data, "pageUp")) this.#scroll -= page;
		else if (matchesKey(data, "pageDown") || typed === " ") this.#scroll += page;
		else if (matchesKey(data, "home") || typed === "g") this.#scroll = 0;
		else if (matchesKey(data, "end") || typed === "G") this.#scroll = Number.MAX_SAFE_INTEGER;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		this.#motion.touch();
		if (event.type === "wheel") {
			this.#scroll += event.wheelDelta ?? 0;
			return { handled: true };
		}
		const act = this.#rows[event.y]?.act;
		if (!act || event.type !== "click" || event.button !== "left") return undefined;
		act(event.x);
		return { handled: true };
	}

	#change(paint: Paint, width: number): { diff: DiffLine[]; lines: Line[] } {
		const edited = this.#options.edited();
		const drawn = this.#drawn;
		if (drawn?.edited === edited && drawn.width === width && drawn.paint === paint) return drawn;
		const { tones } = paint;
		const diff = drawn?.edited === edited ? drawn.diff : this.#options.change(edited);
		const { lines } = changeLines(diff, {
			tones,
			room: width,
			thread: ramp(mixed(tones.line, tones.done, 0.6), tones.line),
			...(this.#options.highlight ? { highlight: this.#options.highlight } : {}),
		});
		this.#drawn = { edited, width, paint, diff, lines };
		return this.#drawn;
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		this.#rows = this.#draw(paint, width);
		return textLines(this.#rows, width, paint.mode);
	}

	#draw(paint: Paint, width: number): Row[] {
		const { tones } = paint;
		const inner = Math.max(10, width - 2 * HOLLOW_SIDE);
		const { diff, lines } = this.#change(paint, inner);
		const answers = this.#answerRows(paint, inner);
		// Around the change: the frame, the air within it and that below the change.
		const room = Math.max(LEAST_LINES, this.#options.height() - 5 - answers.length);
		const { added, removed } = counted(diff);
		const glow = ramp(mixed(tones.line, tones.asks, 0.45), tones.asks)(0.35 + 0.65 * this.#motion.breath(2400));
		return hollow(width, {
			left: [
				run("Proposed edit", tones.asks, { bold: true }),
				run(added > 0 ? `  +${added}` : "", tones.done),
				run(removed > 0 ? `  −${removed}` : "", tones.failed),
			],
			below: hints(tones, this.#keys(lines.length > room)),
			body: [blank(), ...this.#window(paint, lines, room), blank(), ...answers, blank()],
			edge: () => glow,
		});
	}

	#keys(isLong: boolean): KeyHint[] {
		if (this.#reason)
			return [
				["↵", "reject it"],
				["esc", "back"],
			];
		return [
			["↑↓", "choose"],
			["↵", "pick"],
			["esc", "stop the turn"],
			...(isLong ? ([["pgup pgdn", "scroll"]] as const) : []),
		];
	}

	/** The lines of the change that fit, with how many there are before and after them. */
	#window({ tones }: Paint, lines: Line[], room: number): Row[] {
		if (lines.length === 0) return [row([run("It changes nothing.", tones.muted)])];
		if (lines.length <= room) {
			this.#scroll = 0;
			return lines.map((line) => row(line));
		}
		this.#room = Math.max(1, room - 2);
		this.#scroll = Math.max(0, Math.min(this.#scroll, lines.length - Math.max(1, room - 1)));
		const above = this.#scroll > 0 ? 1 : 0;
		const isAtEnd = this.#scroll + room - above >= lines.length;
		const shown = lines.slice(this.#scroll, this.#scroll + Math.max(1, room - above - (isAtEnd ? 0 : 1)));
		const more = (count: number, sign: string) =>
			count > 0 ? [row([mark(`${sign} ${count} more ${count === 1 ? "line" : "lines"}`, tones.faint)])] : [];
		return [
			...more(this.#scroll, "↑"),
			...shown.map((line) => row(line)),
			...more(lines.length - this.#scroll - shown.length, "↓"),
		];
	}

	#answerRows({ tones }: Paint, inner: number): Row[] {
		const context = { tones, motion: this.#motion, room: inner };
		const reason = this.#reason;
		if (reason) reason.focused = true;
		const typed = inner - CHOICE_INDENT - 1;
		const rows: Row[] = wrapped([run(this.#options.question, tones.text, { bold: true })], inner).map((line) =>
			row(line),
		);
		this.#answers.forEach((answer, index) => {
			const inPlace = answer === "reject" && reason ? [raw(reason.render(typed)[0] ?? "", typed)] : undefined;
			const choice = { label: LABELS[answer], inPlace };
			rows.push(...choiceRows(context, choice, index, index === this.#at, () => this.#take(answer)));
		});
		const note = this.#note;
		if (note)
			rows.push(
				blank(),
				...wrapped([run(note.text, note.isWarning ? tones.asks : tones.muted)], inner).map((line) => row(line)),
			);
		return rows;
	}
}

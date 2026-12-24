// What the agent asks, and your answers as you give them: the same for every look, which only draw it. A digit picks,
// any letter starts an answer in your own words, Tab adds a note to the answer you are on, and several questions end in
// a page with your answers before they are sent.
import { decodePrintableKey, Input, matchesKey } from "@earendil-works/pi-tui";
import type { Diff } from "./session.ts";

export interface Option {
	label: string;
	about: string;
	recommended?: boolean;
	/** What it would look like, as a few lines of code. */
	sample?: string[];
}

export interface Question {
	/** One or two words that name it. */
	name: string;
	asks: string;
	several?: boolean;
	options: Option[];
	/** What the row for your own words says. */
	own?: string;
	/** An edit it asks about. */
	edit?: { path: string; diff: Diff[] };
}

export interface Answer {
	name: string;
	asks: string;
	picked: string[];
	own?: string;
	notes: { on: string; says: string }[];
}

export class Form {
	readonly questions: readonly Question[];
	/** The question you are at, or the page with your answers after the last. */
	at = 0;
	readonly cursor: number[];
	readonly picked: Set<number>[];
	readonly own: string[];
	readonly notes = new Map<string, string>();
	writing: { what: "own" | "note"; input: Input } | undefined;
	/** Whether answers lie side by side, so ← and → go between them rather than between questions. */
	sideways = false;
	readonly #send: (answers: Answer[] | undefined) => void;

	constructor(questions: readonly Question[], send: (answers: Answer[] | undefined) => void) {
		this.questions = questions;
		this.#send = send;
		this.cursor = questions.map((question) =>
			Math.max(
				0,
				question.options.findIndex((each) => each.recommended),
			),
		);
		this.picked = questions.map(() => new Set());
		this.own = questions.map(() => "");
	}

	get question(): Question | undefined {
		return this.questions[this.at];
	}

	get reviewing(): boolean {
		return this.at >= this.questions.length;
	}

	get rows(): number {
		return this.question ? this.question.options.length + 1 : 2;
	}

	/** The row you are on: an option, your own words after them, or on the last page, to send or to change. */
	get row(): number {
		return this.reviewing ? this.#review : (this.cursor[this.at] ?? 0);
	}

	#review = 0;

	isAnswered(at: number): boolean {
		return (this.picked[at]?.size ?? 0) > 0 || (this.own[at] ?? "") !== "";
	}

	note(option: number, at = this.at): string | undefined {
		return this.notes.get(`${at}:${option}`);
	}

	answers(): Answer[] {
		return this.questions.map((question, at) => {
			const picked = question.options.filter((_, index) => this.picked[at]?.has(index));
			const own = this.own[at];
			return {
				name: question.name,
				asks: question.asks,
				picked: picked.map((option) => option.label),
				...(own ? { own } : {}),
				notes: question.options.flatMap((option, index) => {
					const says = this.picked[at]?.has(index) ? this.note(index, at) : undefined;
					return says ? [{ on: option.label, says }] : [];
				}),
			};
		});
	}

	#move(to: number): void {
		const row = (to + this.rows) % this.rows;
		if (this.reviewing) this.#review = row;
		else this.cursor[this.at] = row;
	}

	#goOn(): void {
		if (this.questions.length === 1) this.#send(this.answers());
		else {
			this.at = Math.min(this.at + 1, this.questions.length);
			this.#review = 0;
		}
	}

	goTo(at: number): void {
		this.writing = undefined;
		this.at = Math.max(0, Math.min(at, this.questions.length));
	}

	#write(what: "own" | "note", start = ""): void {
		const input = new Input({ prompt: "", placeholder: "" });
		input.focused = true;
		const before = what === "own" ? (this.own[this.at] ?? "") : (this.note(this.row) ?? "");
		if (before) input.setValue(before);
		if (start) input.handleInput(start);
		this.writing = { what, input };
	}

	/** Takes a row, as Enter, a digit or a click does. */
	take(row: number, byDigit = false): void {
		this.#move(row);
		if (this.reviewing) {
			if (row === 0) this.#send(this.answers());
			else this.goTo(0);
			return;
		}
		const question = this.question as Question;
		if (row === question.options.length) {
			// Enter keeps what you wrote before; its digit, or any letter, goes on writing it.
			if (this.own[this.at] && !byDigit) this.#goOn();
			else this.#write("own");
			return;
		}
		const picked = this.picked[this.at] as Set<number>;
		if (question.several && byDigit) {
			if (picked.has(row)) picked.delete(row);
			else picked.add(row);
			return;
		}
		if (question.several) {
			if (picked.size === 0) picked.add(row);
		} else {
			picked.clear();
			picked.add(row);
			this.own[this.at] = "";
		}
		this.#goOn();
	}

	key(data: string): void {
		const { writing } = this;
		if (writing) {
			if (matchesKey(data, "escape")) this.writing = undefined;
			else if (matchesKey(data, "enter") || matchesKey(data, "tab")) this.#written(writing);
			else writing.input.handleInput(data);
			return;
		}
		const typed = decodePrintableKey(data) ?? data;
		const question = this.question;
		if (matchesKey(data, "escape")) {
			if (this.at === 0) this.#send(undefined);
			else this.goTo(this.at - 1);
		} else if (matchesKey(data, "up")) this.#move(this.row - 1);
		else if (matchesKey(data, "down")) this.#move(this.row + 1);
		else if (matchesKey(data, "left")) this.sideways ? this.#move(this.row - 1) : this.goTo(this.at - 1);
		else if (matchesKey(data, "right")) {
			if (this.sideways) this.#move(this.row + 1);
			else if (this.at < this.questions.length - 1 || (this.questions.length > 1 && !this.reviewing))
				this.goTo(this.at + 1);
		} else if (matchesKey(data, "enter")) this.take(this.row);
		else if (/^[1-9]$/.test(typed) && Number(typed) <= this.rows) this.take(Number(typed) - 1, true);
		else if (typed === " " && question?.several && this.row < question.options.length) this.take(this.row, true);
		else if (matchesKey(data, "tab") && question && this.row < question.options.length) this.#write("note");
		else if (question && /^[^\p{C}\s]$/u.test(typed)) {
			this.cursor[this.at] = question.options.length;
			this.#write("own", data);
		}
	}

	#written(writing: { what: "own" | "note"; input: Input }): void {
		const text = writing.input.getValue().trim();
		const at = this.at;
		this.writing = undefined;
		if (writing.what === "note") {
			const name = `${at}:${this.row}`;
			if (text) this.notes.set(name, text);
			else this.notes.delete(name);
			return;
		}
		this.own[at] = text;
		if (!text) return;
		if (!this.question?.several) this.picked[at]?.clear();
		this.#goOn();
	}
}

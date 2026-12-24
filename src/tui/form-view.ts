// The form the agent's questions show in, in place of the message box: the question, its answers, what one would look
// like beside them, and with several questions, your answers before they are sent. It opens upward, as light spreads.
import type { Component, Focusable, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { CHOICE_INDENT, choiceRows, windowed } from "./choices.ts";
import { type Answer, Form, type Question } from "./form.ts";
import { HOLLOW_SIDE, hints, hollow, type KeyHint } from "./hollow.ts";
import { blank, filled, folded, type Line, mark, type Row, raw, row, run, textLines, wrapped } from "./ink.ts";
import { ramp } from "./light.ts";
import { breath, Motion } from "./motion.ts";
import { mixed, type Paint } from "./tones.ts";

/** From how wide the inside of the form is on, a sample stands beside the answers. */
const BESIDE = 96;

/** The rows of the form besides the question and its answers: its frame, and the air within it. */
const AROUND = 4;

/** What a page of the form shows. */
interface Asked {
	/** The question, which stays while what is below it scrolls. */
	asks: Row[];
	rows: Row[];
	/** The rows of the answer you are on. */
	chosen: { from: number; to: number };
}

export interface FormViewOptions {
	questions: readonly Question[];
	paint: () => Paint;
	requestRender: () => void;
	/** The most rows the form may take. */
	height: () => number;
	isStill?: boolean;
	/** Colors the lines of a sample by its language. */
	highlight: (code: string, lang: string | undefined) => Line[];
	/** Your answers, or undefined where you leave the form. */
	done: (answers: Answer[] | undefined) => void;
}

/** What a person reads of an answer: what was picked, and their own words in quotes. */
export function answerText({ picked, own }: Pick<Answer, "picked" | "own">): string {
	return [...picked, ...(own ? [`“${own}”`] : [])].join(", ") || "nothing";
}

/** A sample's lines, and its language where it is given in a fence. */
function sampleOf(sample: string): { code: string; lang: string | undefined } {
	const fenced = /^\s*(?:```|~~~)(\S*)[^\n]*\n([\s\S]*?)\n?(?:```|~~~)?\s*$/.exec(sample);
	return fenced
		? { code: fenced[2] ?? "", lang: fenced[1] || undefined }
		: { code: sample.replace(/\s+$/, ""), lang: undefined };
}

export class FormView implements Component, Focusable {
	/** It draws a frame of its own, so none is drawn around it. */
	readonly hasFrame = true;
	readonly #options: FormViewOptions;
	readonly #form: Form;
	readonly #motion: Motion;
	#rows: Row[] = [];
	#focused = false;

	constructor(options: FormViewOptions) {
		this.#options = options;
		this.#motion = new Motion(options.requestRender);
		this.#motion.still = options.isStill === true;
		this.#form = new Form(options.questions, options.done);
	}

	get focused(): boolean {
		return this.#focused;
	}

	set focused(value: boolean) {
		this.#focused = value;
		if (this.#form.writing) this.#form.writing.input.focused = value;
	}

	dispose(): void {
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleInput(data: string): void {
		this.#form.key(data);
		if (this.#form.writing) this.#form.writing.input.focused = this.#focused;
		this.#options.requestRender();
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel") {
			this.handleInput((event.wheelDelta ?? 0) < 0 ? "\x1b[A" : "\x1b[B");
			return { handled: true };
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		const act = this.#rows[event.y]?.act;
		if (!act) return undefined;
		act(event.x);
		this.#options.requestRender();
		return { handled: true };
	}

	#typed(width: number): Line {
		return [raw(this.#form.writing?.input.render(Math.max(4, width))[0] ?? "", Math.max(4, width))];
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		this.#rows = this.#draw(paint, width);
		return textLines(this.#rows, width, paint.mode);
	}

	#draw({ tones }: Paint, width: number): Row[] {
		const form = this.#form;
		const motion = this.#motion;
		const inner = width - 2 * HOLLOW_SIDE;
		const { now } = motion;
		if (!motion.still) motion.breathe(80);
		const names: Line = form.questions.flatMap((question, at) => {
			const here = at === form.at;
			return [
				run(at > 0 ? "  " : "", tones.muted),
				run(question.name, here ? tones.asks : tones.muted, { bold: here }),
				run(form.isAnswered(at) && !here ? " ✓" : "", tones.done),
			];
		});
		if (form.questions.length > 1)
			names.push(run("  Send", form.reviewing ? tones.asks : tones.faint, { bold: form.reviewing }));

		const { asks, rows, chosen } = form.reviewing ? this.#review(tones, inner) : this.#question(tones, inner);
		const most = Math.max(6, this.#options.height() - AROUND);
		// The question stays as its answers scroll, though a long one may take no more than half of the room.
		const half = Math.max(1, Math.floor(most / 2) - 1);
		const said = asks.length > half ? [...asks.slice(0, half - 1), row([run("…", tones.muted)])] : asks;
		const answers = windowed(rows, chosen, most - said.length - 1, tones);
		const body = [blank(), ...said, blank(), ...answers, blank()];
		const tall = Math.max(1, Math.round(motion.glide("form", body.length, 240, 1)));
		const glow = ramp(mixed(tones.line, tones.asks, 0.45), tones.asks);
		return hollow(width, {
			left: names,
			right: form.reviewing || form.writing ? [] : [run("or just type", tones.muted)],
			below: hints(tones, this.#keys()),
			body: body.slice(-tall),
			edge: () => glow(motion.still ? 1 : 0.35 + 0.65 * breath(now, 2400)),
		});
	}

	#keys(): KeyHint[] {
		const form = this.#form;
		if (form.writing)
			return [
				["↵", "done"],
				["esc", "leave it"],
			];
		if (form.reviewing)
			return [
				["↵", "send"],
				["esc", "back"],
			];
		return [
			["↑↓", "choose"],
			...(form.question?.several
				? ([
						["space", "tick"],
						["↵", "go on"],
					] as const)
				: ([["↵", "pick"]] as const)),
			["⇥", "add a note"],
			["esc", form.at > 0 ? "back" : "stop"],
		];
	}

	#review(tones: Paint["tones"], inner: number): Asked {
		const form = this.#form;
		const asks = [row([run("Send these answers?", tones.text, { bold: true })])];
		const rows: Row[] = [];
		const wide = Math.max(...form.questions.map((question) => question.name.length)) + 3;
		const room = Math.max(10, inner - wide);
		for (const answer of form.answers()) {
			wrapped([run(answerText(answer), tones.text)], room).forEach((line, at) => {
				rows.push(row([run(at === 0 ? answer.name.padEnd(wide) : " ".repeat(wide), tones.muted), ...line]));
			});
			for (const note of answer.notes)
				for (const line of wrapped([run(`“${note.says}”`, tones.muted)], room))
					rows.push(row([run(" ".repeat(wide)), ...line]));
		}
		rows.push(blank());
		const from = rows.length;
		const context = { tones, motion: this.#motion, room: inner };
		["Send", "Change an answer"].forEach((label, index) => {
			rows.push(...choiceRows(context, { label }, index, form.row === index, () => form.take(index), "review"));
		});
		return { asks, rows, chosen: { from, to: rows.length - 1 } };
	}

	#question(tones: Paint["tones"], inner: number): Asked {
		const form = this.#form;
		const question = form.question;
		if (!question) return { asks: [], rows: [], chosen: { from: 0, to: 0 } };
		const asks = question.asks
			.split("\n")
			.flatMap((line, at) => wrapped([run(line, at === 0 ? tones.text : tones.soft, { bold: at === 0 })], inner))
			.map((line) => row(line));
		const rows: Row[] = [];
		const hasSamples = question.options.some((option) => option.sample);
		const isBeside = inner >= BESIDE && hasSamples;
		const column = isBeside ? Math.floor(inner * 0.5) : inner;
		const context = { tones, motion: this.#motion, room: column };
		const chosen = { from: 0, to: 0 };
		const add = (index: number, drawn: Row[]) => {
			if (form.row === index) [chosen.from, chosen.to] = [rows.length, rows.length + drawn.length - 1];
			rows.push(...drawn);
		};
		question.options.forEach((option, index) => {
			const here = form.row === index;
			const picked = form.picked[form.at]?.has(index) === true;
			const note = form.note(index);
			const room = Math.min(64, column - CHOICE_INDENT - 3);
			const more: Line[] = [];
			if (form.writing?.what === "note" && here) more.push([run("“", tones.accent), ...this.#typed(room)]);
			else if (note) more.push(...wrapped([run(`“${note}”`, tones.accent)], room));
			if (here && option.sample && !isBeside)
				more.push(
					...this.#sample(option.sample, column - CHOICE_INDENT - 4).map((line) => [mark("▏ ", tones.line), ...line]),
				);
			add(
				index,
				choiceRows(
					context,
					{
						label: option.label,
						about: option.about,
						isRecommended: option.recommended === true,
						isTicked: question.several ? picked : undefined,
						more,
					},
					index,
					here,
					() => form.take(index, question.several),
					`at:${form.at}`,
				),
			);
		});
		const last = question.options.length;
		const own = form.own[form.at];
		add(
			last,
			choiceRows(
				context,
				{
					label: own ? `“${own}”` : "Something else…",
					isQuiet: !own,
					inPlace: form.writing?.what === "own" ? this.#typed(column - CHOICE_INDENT - 1) : undefined,
				},
				last,
				form.row === last,
				() => form.take(last),
				`at:${form.at}`,
			),
		);
		if (isBeside) this.#beside(rows, { column, inner }, question.options[form.row]?.sample, tones);
		return { asks, rows, chosen };
	}

	/** What the answer you are on would look like, beside the answers. */
	#beside(
		rows: Row[],
		{ column, inner }: { column: number; inner: number },
		sample: string | undefined,
		tones: Paint["tones"],
	): void {
		const lines = sample ? this.#sample(sample, inner - column - 2) : [];
		const fresh = this.#motion.settled(`sample:${this.#form.at}`, this.#form.row, 260);
		while (rows.length < lines.length) rows.push(blank());
		for (let at = 0; at < rows.length; at++) {
			const shown = (lines[at] ?? []).map((one) => ({
				...one,
				fg: mixed(tones.line, one.fg ?? tones.text, fresh),
			}));
			const each = rows[at] as Row;
			rows[at] = {
				...each,
				line: [...filled(each.line, column), mark("▏ ", mixed(tones.line, tones.asks, 0.3)), ...shown],
			};
		}
	}

	#sample(sample: string, room: number): Line[] {
		const { code, lang } = sampleOf(sample);
		return this.#options.highlight(code, lang).flatMap((line) => folded(line, room));
	}
}

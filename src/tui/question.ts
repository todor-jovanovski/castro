// A question with a few answers in the hollow that takes your keys, whoever asks it: pi, an extension or castro import.
import { type Component, decodePrintableKey, matchesKey, stripTerminalSequences } from "@earendil-works/pi-tui";
import { choiceRows } from "./choices.ts";
import { HOLLOW_SIDE, hints, hollow, type KeyHint } from "./hollow.ts";
import { blank, mark, plain, type Row, row, run, textLines, wrapped } from "./ink.ts";
import { Motion } from "./motion.ts";
import type { Paint, Tones } from "./tones.ts";

/** Something that is asked, its first line the question, over what you answer it with. */
export function askingRows(tones: Tones, wide: number, asks: string, body: Row[], keys: readonly KeyHint[]): Row[] {
	const said = stripTerminalSequences(asks)
		.split("\n")
		.flatMap((line, at) =>
			wrapped(
				[run(plain(line), at === 0 ? tones.text : tones.soft, { bold: at === 0 })],
				Math.max(1, wide - 2 * HOLLOW_SIDE),
			),
		);
	return hollow(wide, {
		below: hints(tones, keys),
		body: [blank(), ...said.map((line) => row(line)), blank(), ...body, blank()],
		edge: () => tones.asks,
	});
}

export interface Choosing {
	asks: string;
	answers: readonly string[];
	/** The answer you are on. */
	at: number;
	/** How many answers show at most. */
	most: number;
	pick: (index: number) => void;
}

/** A question and its answers, as many of them as there is room for around the one you are on. */
export function choosingRows(
	{ tones, motion, wide }: { tones: Tones; motion: Motion; wide: number },
	{ asks, answers, at, most, pick }: Choosing,
): Row[] {
	const room = Math.max(1, wide - 2 * HOLLOW_SIDE);
	const from = Math.max(0, Math.min(at - Math.floor(most / 2), answers.length - most));
	const rows = answers
		.slice(from, from + most)
		.flatMap((label, place) =>
			choiceRows(
				{ tones, motion, room },
				{ label: plain(label) },
				from + place,
				from + place === at,
				() => pick(from + place),
				"select",
			),
		);
	if (answers.length > most) rows.push(row([mark(`     ${at + 1} of ${answers.length}`, tones.faint)]));
	return askingRows(tones, wide, asks, rows, [
		["↑↓", "choose"],
		["↵", "pick"],
		["esc", "leave it"],
	]);
}

export interface QuestionOptions {
	asks: string;
	answers: readonly string[];
	paint: () => Paint;
	requestRender: () => void;
	/** The answer you picked, or nothing where you leave the question. */
	done: (index: number | undefined) => void;
}

/** One question with a few answers, for a program that is no agent. */
export class QuestionView implements Component {
	readonly #options: QuestionOptions;
	readonly #motion: Motion;
	#at = 0;

	constructor(options: QuestionOptions) {
		this.#options = options;
		this.#motion = new Motion(options.requestRender);
	}

	dispose(): void {
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleInput(data: string): void {
		const { answers, done, requestRender } = this.#options;
		const digit = Number(decodePrintableKey(data) ?? data);
		if (matchesKey(data, "up")) this.#at = Math.max(0, this.#at - 1);
		else if (matchesKey(data, "down")) this.#at = Math.min(answers.length - 1, this.#at + 1);
		else if (matchesKey(data, "enter")) done(this.#at);
		else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) done(undefined);
		else if (digit >= 1 && digit <= answers.length) done(digit - 1);
		requestRender();
	}

	render(wide: number): string[] {
		const { tones, mode } = this.#options.paint();
		const { asks, answers, done } = this.#options;
		const choosing = { asks, answers, at: this.#at, most: answers.length, pick: done };
		return textLines(choosingRows({ tones, motion: this.#motion, wide }, choosing), wide, mode);
	}
}

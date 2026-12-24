// The answers you choose from, numbered, with a mark before the one you are on, wherever something is asked. Casterm
// reads them off the screen in this form, so a question can be answered from outside its pane too.
import { type Line, mark, type Row, row, run, wrapped } from "./ink.ts";
import { ramp } from "./light.ts";
import type { Motion } from "./motion.ts";
import type { Tones } from "./tones.ts";

export interface Choice {
	label: string;
	about?: string | undefined;
	isRecommended?: boolean;
	/** Whether it is ticked, where several may be; undefined where one is picked. */
	isTicked?: boolean | undefined;
	/** What stands in place of the label, as what is being typed there. */
	inPlace?: Line | undefined;
	/** Quieter than the others, as the row for your own words. */
	isQuiet?: boolean;
	/** Lines below it, such as a note. */
	more?: Line[];
}

/** What the mark and the number before an answer take. */
export const CHOICE_INDENT = 5;

/** The rows of an answer: `isHere` where you are on it. */
export function choiceRows(
	{ tones, motion, room }: { tones: Tones; motion: Motion; room: number },
	{ label, about, isRecommended, isTicked, inPlace, isQuiet, more = [] }: Choice,
	index: number,
	isHere: boolean,
	act: () => void,
	name = "choice",
): Row[] {
	const lit = isHere ? motion.settled(`${name}:${index}`, isHere, 160) : 1;
	if (!isHere) motion.settled(`${name}:${index}`, false, 160);
	const chosen = isHere ? mark("❯ ", ramp(tones.line, tones.asks)(lit)) : mark("  ");
	const number = mark(`${index + 1}. `, isHere ? tones.asks : tones.faint);
	const tick = isTicked === undefined ? [] : [run(isTicked ? "● " : "○ ", isTicked ? tones.done : tones.faint)];
	const indent = index >= 9 ? CHOICE_INDENT + 1 : CHOICE_INDENT;
	const inside = isTicked === undefined ? 0 : 2;
	const most = Math.max(10, room - indent - inside);
	const ink = isHere ? tones.text : isQuiet ? tones.muted : tones.soft;
	const words: Line = [run(label, ink, { bold: isHere })];
	if (isRecommended) words.push(run("  recommended", isHere ? tones.muted : tones.faint));
	const [first = [], ...rest] = inPlace ? [inPlace] : wrapped(words, most);
	const air = mark(" ".repeat(indent + inside));
	return [
		row([chosen, number, ...tick, ...first], act),
		...rest.map((line) => row([air, ...line], act)),
		...(about ? wrapped([run(about, isHere ? tones.soft : tones.faint)], most) : []).map((line) =>
			row([air, ...line], act),
		),
		...more.map((line) => row([air, ...line], act)),
	];
}

/** The rows that fit, with the chosen ones among them, and a sign where some are left out. */
export function windowed(rows: Row[], chosen: { from: number; to: number }, most: number, tones: Tones): Row[] {
	if (rows.length <= most) return rows;
	const room = Math.max(1, most - 2);
	const from = Math.max(0, Math.min(chosen.from - 1, Math.max(0, Math.min(rows.length - room, chosen.to - room + 1))));
	const start = chosen.to < room ? 0 : from;
	const end = Math.min(rows.length, start + room);
	const more = (count: number, sign: string) => row(count > 0 ? [mark(`${sign} ${count} more`, tones.faint)] : []);
	return [more(start, "↑"), ...rows.slice(start, end), more(rows.length - end, "↓")];
}

// The dialogs of pi's and its extensions', in the frame of whatever takes your keys: in the message box's place, and on
// their own where pi asks something before the agent's screen is up, as whether to trust a folder or which session to
// resume. A question burns amber, and its answers are numbered; anything else has the edge of a list.
import {
	ExtensionEditorComponent,
	ExtensionInputComponent,
	ExtensionSelectorComponent,
	SessionSelectorComponent,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	decodePrintableKey,
	matchesKey,
	SelectList,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { HOLLOW_SIDE, hollow } from "../../tui/hollow.ts";
import { blank, cut, type Line, mark, type Row, raw, row, run, textLines, toText } from "../../tui/ink.ts";
import { Motion } from "../../tui/motion.ts";
import { askingRows, choosingRows } from "../../tui/question.ts";
import { mixed, type Paint } from "../../tui/tones.ts";

/** Where a mouse event on a dialog goes to in what the dialog holds. */
export interface Inside {
	component: Component;
	/** The component's own line at a line of the dialog, or undefined where there is none. */
	lineAt: (y: number) => { x: number; y: number } | undefined;
	width: number;
	height: number;
}

export interface Dialog {
	rows: Row[];
	inside?: Inside;
}

interface Drawing {
	paint: Paint;
	motion: Motion;
	/** How wide it is, and how many rows the terminal has. */
	wide: number;
	rows: number;
}

/** What Castro reads of pi's dialogs, which their types keep to themselves. */
interface SelectorData {
	options: string[];
	selectedIndex: number;
	titleText: { text: string };
	onSelectCallback(option: string): void;
}
interface InputData {
	input: Component & { prompt: string };
	titleText: { text: string };
}

/** The question a component holds, as the login does a choice, or the component itself. */
function held(component: Component): Component {
	const [only, ...others] = component instanceof Container ? component.children : [];
	return only instanceof ExtensionSelectorComponent && others.length === 0 ? only : component;
}

/** The arrow pi puts before what is chosen, after any color it starts with. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences start with Esc.
const ARROW = /^((?:\s|\x1b\[[\d;]*m)*)[→›] /;
/** How far in a list you are, as pi says it. */
const PLACE = /^(\s*)\((\d+)\/(\d+)\)\s*$/;

/** A line of a list or a dialog of pi's, with the look's signs in it. */
export function dressedLine(line: string, paint: Paint): string {
	const { faint, accent } = paint.tones;
	const [, air = "", at, all] = PLACE.exec(stripTerminalSequences(line)) ?? [];
	if (at) return `${air}${paint.fg(faint, `${at} of ${all}`)}`;
	return line.startsWith("> ") ? `${paint.fg(accent, "❯")} ${line.slice(2)}` : line.replace(ARROW, "$1❯ ");
}

const isRule = (line: string | undefined) => line !== undefined && /^\s*─+\s*$/.test(stripTerminalSequences(line));
const isEmpty = (line: string | undefined) => line !== undefined && stripTerminalSequences(line).trim() === "";

/** Whether a dialog is being drawn in its frame, where it draws what is inside alone. */
let isFramed = false;

function linesInside(component: Component, width: number): readonly string[] {
	isFramed = true;
	try {
		return component.render(width);
	} finally {
		isFramed = false;
	}
}

/** Draws a dialog: a question with its answers or a field, or in the frame, what it draws itself. */
export function dialogOf(dialog: Component, { paint, motion, wide, rows }: Drawing): Dialog {
	const { tones } = paint;
	const inner = Math.max(1, wide - 2 * HOLLOW_SIDE);
	const component = held(dialog);
	if (component instanceof ExtensionSelectorComponent) {
		const data = component as unknown as SelectorData;
		const choosing = {
			asks: data.titleText.text,
			answers: data.options,
			at: data.selectedIndex,
			most: Math.max(4, Math.min(12, rows - 14)),
			pick: (index: number) => data.onSelectCallback(data.options[index] ?? ""),
		};
		return { rows: choosingRows({ tones, motion, wide }, choosing) };
	}
	if (component instanceof ExtensionInputComponent) {
		const { input, titleText } = component as unknown as InputData;
		input.prompt = "";
		const field = input.render(Math.max(1, inner - 2))[0] ?? "";
		return {
			rows: askingRows(
				tones,
				wide,
				titleText.text,
				[row([mark("❯ ", tones.asks), raw(field, inner - 2)])],
				[
					["↵", "done"],
					["esc", "leave it"],
				],
			),
		};
	}
	const lines = linesInside(component, inner).map((line) => dressedLine(line, paint));
	let [from, to] = [0, lines.length];
	while (from < to && (isRule(lines[from]) || isEmpty(lines[from]))) from++;
	while (to > from && (isRule(lines[to - 1]) || isEmpty(lines[to - 1]))) to--;
	const edge = component instanceof ExtensionEditorComponent ? tones.asks : mixed(tones.line, tones.accent, 0.35);
	return {
		rows: hollow(wide, {
			body: [blank(), ...lines.slice(from, to).map((line) => row([raw(line)])), blank()],
			edge: () => edge,
		}),
		inside: {
			component,
			lineAt: (y) => (y >= 2 && y < 2 + to - from ? { x: HOLLOW_SIDE, y: y - 2 + from } : undefined),
			width: inner,
			height: lines.length,
		},
	};
}

/**
 * Has pi's own dialogs and lists look as the rest does, wherever they are drawn: the answer you are on behind ❯, and in
 * the dialogs extensions open, a digit picks an answer. `paint` gives the colors, or nothing while they are unknown,
 * before which a dialog that stands on its own is not drawn, so it does not change color as it opens.
 */
export function dressDialogs(paint: () => Paint | undefined): void {
	const selector = ExtensionSelectorComponent.prototype;
	const { handleInput } = selector;
	selector.handleInput = function (data: string) {
		const typed = decodePrintableKey(data) ?? data;
		const { options, onSelectCallback } = this as unknown as SelectorData;
		const picked = /^[1-9]$/.test(typed) ? options[Number(typed) - 1] : undefined;
		if (picked !== undefined && !matchesKey(data, "enter")) onSelectCallback.call(this, picked);
		else handleInput.call(this, data);
	};

	const motion = new Motion(() => {});
	motion.still = true;
	const standing = [ExtensionSelectorComponent, ExtensionInputComponent, SessionSelectorComponent];
	for (const prototype of standing.map((each) => each.prototype as Component)) {
		const { render } = prototype;
		prototype.render = function (this: Component, wide: number) {
			if (isFramed) return render.call(this, wide);
			const known = paint();
			if (!known) return [];
			const { rows } = dialogOf(this, { paint: known, motion, wide, rows: process.stdout.rows ?? 24 });
			return textLines(rows, wide, known.mode);
		};
	}
	dressLists(paint);
}

interface Item {
	value: string;
	label?: string;
}

function dressLists(paint: () => Paint | undefined): void {
	const list = SelectList.prototype as unknown as {
		renderItem(item: Item, isSelected: boolean, width: number, about: string | undefined, column: number): string;
	};
	const { renderItem } = list;
	list.renderItem = function (item, isSelected, wide, about, column) {
		const known = paint();
		if (!known) return renderItem.call(this, item, isSelected, wide, about, column);
		const { tones, mode } = known;
		const room = Math.max(1, wide - 2);
		const names = Math.max(8, Math.min(column, Math.floor(room * 0.6)));
		const label = truncateToWidth(item.label || item.value, about ? names - 2 : room, "…");
		const line: Line = [
			mark(isSelected ? "❯ " : "  ", tones.accent),
			run(label, isSelected ? tones.text : tones.soft, { bold: isSelected }),
		];
		if (about && room - names > 10)
			line.push(
				run(" ".repeat(Math.max(2, names - visibleWidth(label)))),
				run(about, isSelected ? tones.soft : tones.faint),
			);
		return toText(cut(line, wide), mode);
	};
}

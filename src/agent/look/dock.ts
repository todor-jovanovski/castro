// What stays below the page: messages that wait their turn, another session that starts to need you, and the hollow you
// write into. The lamp is in it: it goes around the edge while the agent works, and else burns in the corner where you
// write. A dialog takes the message box's place in the same hollow, so there is one place to look for what takes your
// keys, whoever asks.
import {
	ExtensionEditorComponent,
	ExtensionInputComponent,
	ExtensionSelectorComponent,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	decodePrintableKey,
	Editor,
	MouseRegion,
	matchesKey,
	SelectList,
	stripTerminalSequences,
	type TuiMouseEvent,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { HOLLOW_SIDE, hints, hollow, type KeyHint } from "../../tui/hollow.ts";
import {
	blank,
	cut,
	fitting,
	type Line,
	mark,
	type Piece,
	plain,
	type Row,
	raw,
	row,
	run,
	textLines,
	toText,
	width,
} from "../../tui/ink.ts";
import { ramp, shimmering } from "../../tui/light.ts";
import { breath } from "../../tui/motion.ts";
import { askingRows, choosingRows } from "../../tui/question.ts";
import { fuel, mixed, type Paint, type Tones } from "../../tui/tones.ts";
import { squares } from "./landing.ts";
import type { Look } from "./look.ts";
import type { MouseAnswer } from "./pi-screen.ts";
import { lasted } from "./thoughts.ts";

/** What stands before the text you write. */
const PROMPT = 2;
/** What the edge of the box and the air of two labels in it take. */
const AROUND_LABELS = 9;
/** How long a session that starts to need you is told of. */
const TOAST_MS = 9000;

/** Where a mouse event on the box goes to in what the box holds. */
interface Inside {
	component: Component;
	/** The component's own line at a line of the box, or undefined where there is none. */
	lineAt: (y: number) => { x: number; y: number } | undefined;
	width: number;
	height: number;
}

/** What Castro reads of pi-tui's message editor, which its types keep to itself. */
interface EditorData {
	renderedVisibleLineCount: number;
	renderedAutocompleteHeight: number;
	scrollOffset: number;
}

interface SelectorData {
	options: string[];
	selectedIndex: number;
	titleText: { text: string };
	onSelectCallback(option: string): void;
}

/** Components of Castro's that draw the hollow themselves. */
const hasOwnFrame = (component: Component): boolean => (component as { hasFrame?: boolean }).hasFrame === true;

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
function dressed(line: string, paint: Paint): string {
	const { faint, accent } = paint.tones;
	const [, air = "", at, all] = PLACE.exec(stripTerminalSequences(line)) ?? [];
	if (at) return `${air}${paint.fg(faint, `${at} of ${all}`)}`;
	return line.startsWith("> ") ? `${paint.fg(accent, "❯")} ${line.slice(2)}` : line.replace(ARROW, "$1❯ ");
}

const isRule = (line: string | undefined) => line !== undefined && /^\s*─+\s*$/.test(stripTerminalSequences(line));
const isEmpty = (line: string | undefined) => line !== undefined && stripTerminalSequences(line).trim() === "";

export class Dock {
	readonly #look: Look;
	#rows: Row[] = [];
	#inside: Inside | undefined;
	#toasts: { from: string; text: string; at: number; go?: () => void } | undefined;

	constructor(look: Look) {
		this.#look = look;
	}

	/** Tells of something elsewhere that needs you, for a few seconds. */
	tell(from: string, text: string, go?: () => void): void {
		this.#toasts = { from, text, at: this.#look.motion.now, ...(go ? { go } : {}) };
		this.#look.screen.ui.requestRender();
	}

	/** Messages that wait until the agent takes them. */
	queue(wide: number): Row[] {
		const { screen, paint, key } = this.#look;
		const { tones } = paint;
		const { steering, followUp } = screen.getAllQueuedMessages();
		const all = [
			...steering.map((text) => ({ text, after: false })),
			...followUp.map((text) => ({ text, after: true })),
		];
		if (all.length === 0) return [];
		const rows = all.map(({ text, after }) =>
			row(
				cut(
					[
						mark(" ↳ ", tones.muted),
						run(plain(text.split("\n")[0] ?? ""), tones.muted),
						run(after ? "  once it is done" : "", tones.faint),
					],
					wide - 1,
				),
			),
		);
		return [blank(), ...rows, row([mark("   "), ...hints(tones, [[key("app.message.dequeue"), "takes them back"]])])];
	}

	/** The line above the message box, where something elsewhere that needs you is told. */
	above(wide: number): Row {
		const { motion, paint } = this.#look;
		const { tones } = paint;
		const toast = this.#toasts;
		if (!toast) return blank();
		const age = motion.now - toast.at;
		if (age > TOAST_MS) {
			this.#toasts = undefined;
			return blank();
		}
		const lit = motion.still ? 1 : Math.min(1, age / 300, (TOAST_MS - age) / 900);
		if (motion.still) motion.breathe(TOAST_MS - age + 1);
		else if (lit < 1) motion.keep();
		else motion.breathe(80);
		const ink = (color: Tones["line"]) => mixed(tones.ground, color, lit);
		const says = cut([run(plain(toast.text), ink(tones.asks))], Math.max(10, wide - toast.from.length - 10));
		const line = [
			mark("● ", ink(ramp(tones.faint, tones.asks)(motion.still ? 1 : 0.4 + 0.6 * breath(motion.now)))),
			run(`${toast.from}  `, ink(tones.soft)),
			...says,
			mark("  "),
		];
		return row([mark(" ".repeat(Math.max(0, wide - width(line)))), ...line], toast.go && (() => toast.go?.()));
	}

	/** The message box, or the dialog in its place. */
	render(wide: number): string[] {
		const { screen, paint } = this.#look;
		const [component] = screen.editorContainer.children;
		this.#inside = undefined;
		if (!component) {
			this.#rows = [];
			return [];
		}
		if (hasOwnFrame(component)) {
			const lines = component.render(wide);
			this.#rows = [];
			this.#inside = { component, lineAt: (y) => ({ x: 0, y }), width: wide, height: lines.length };
			return [...lines];
		}
		this.#rows = component === screen.editor ? this.#composer(component, wide) : this.#dialog(component, wide);
		return textLines(this.#rows, wide, paint.mode);
	}

	rowAt(y: number): Row | undefined {
		return this.#rows[y];
	}

	handleMouse(event: TuiMouseEvent): MouseAnswer {
		const act = this.#rows[event.y]?.act;
		if (act) {
			if (event.type !== "click" || event.button !== "left") return undefined;
			act(event.x);
			return { handled: true };
		}
		const inside = this.#inside;
		const at = inside?.lineAt(event.y);
		if (!inside || !at || event.x < at.x) return undefined;
		return new MouseRegion(inside.component, () => undefined).handleMouse({
			...event,
			x: event.x - at.x,
			y: at.y,
			width: inside.width,
			height: inside.height,
		});
	}

	#composer(editor: Component, wide: number): Row[] {
		const look = this.#look;
		const { screen, motion, paint } = look;
		const { tones } = paint;
		const { now } = motion;
		const inner = wide - 2 * HOLLOW_SIDE;
		const status = screen.activeStatusIndicator;
		const isWorking = status !== undefined;
		const isShell = screen.isBashMode;
		const drawn = [...editor.render(Math.max(1, inner - PROMPT))];
		const isEditor = editor instanceof Editor;
		const { renderedVisibleLineCount, renderedAutocompleteHeight, scrollOffset } = editor as unknown as EditorData;
		const shown = isEditor ? renderedVisibleLineCount : drawn.length - 2;
		const menu = isEditor && renderedAutocompleteHeight > 0 ? drawn.slice(2 + shown) : [];

		const prompt = mark("❯ ", isShell ? tones.done : isWorking ? tones.muted : tones.accent);
		const hint = look.landingHint;
		const body: Row[] =
			hint === undefined
				? drawn
						.slice(1, 1 + shown)
						.map((line, index) => row([index === 0 ? prompt : mark("  "), raw(line, inner - PROMPT)]))
				: [
						row([
							prompt,
							run(hint.slice(0, 1), tones.ground, { bg: tones.soft }),
							run(hint.slice(1), tones.faint),
							mark("  ↵", tones.muted),
						]),
					];
		const written = body.length;
		if (menu.length > 0) body.push(blank(), ...menu.map((line) => row([raw(dressed(line, paint))])));
		this.#inside = {
			component: editor,
			lineAt: (y) => {
				if (y >= 1 && y <= written) return { x: HOLLOW_SIDE + PROMPT, y };
				if (menu.length > 0 && y >= written + 2 && y < written + 2 + menu.length) return { x: HOLLOW_SIDE, y };
				return undefined;
			},
			width: inner - PROMPT,
			height: drawn.length,
		};

		const ended = motion.settled("ended", look.turnsEnded, 1100);
		const flash = ramp(look.hasFailed ? tones.failed : tones.done, tones.line);
		const walk = ramp(tones.line, status?.kind === "retry" ? tones.asks : tones.works);
		const rests = ramp(tones.line, isShell ? tones.done : tones.accent);
		// The lamp is in the box: it goes around its edge while the agent works, and else burns in the corner where you write.
		const since = motion.age("walk", isWorking);
		if (isWorking) motion.flow();
		const at = isWorking && !motion.still ? (since / 4200) % 1 : 0;
		const reach = 0.075;
		const strength = isWorking ? (motion.still ? 1 : Math.min(1, since / 500)) : look.lampInBox * 0.8;
		const edge = (around: number) => {
			if (!isWorking && ended < 1) return flash(ended);
			const straight = Math.abs(around - at);
			const away = Math.min(straight, 1 - straight);
			const falls = away > reach ? 0 : 0.5 * (1 + Math.cos((Math.PI * away) / reach)) * strength;
			return (isWorking ? walk : rests)(falls);
		};

		const left: Line = [];
		if (status) {
			const doing = status.kind === "working" ? (screen.workingMessage ?? look.doing) : status.message;
			const said = plain(doing)
				.replace(/\s*\([^)]*to (?:cancel|interrupt)\)\s*$/, "")
				.replace(/\.{3}$/, "");
			left.push(...shimmering(said, now, tones.soft, tones.text));
			const took = status.kind === "working" ? look.turnMs : motion.age("status", status);
			if (took !== undefined && took >= 100) left.push(run(`  ${lasted(took)}`, tones.faint));
		} else if (isShell) {
			const isKept = (editor as { getText?: () => string }).getText?.().trimStart().startsWith("!!");
			left.push(run("Shell", tones.done), run(isKept ? "  kept from the agent" : "", tones.faint));
		}
		if (isEditor && scrollOffset > 0)
			left.push(run(`${left.length > 0 ? "  " : ""}↑ ${scrollOffset} more`, tones.faint));

		const below = [hints(tones, this.#hints(isWorking, status?.kind)), ...this.#below(drawn[1 + shown], tones)].filter(
			(line) => width(line) > 0,
		);
		const beneath = below.flatMap((line, index) => (index > 0 ? [run("  "), ...line] : line));
		return hollow(wide, {
			left,
			right: this.#plan(tones, wide),
			below: beneath,
			belowRight: this.#model(paint, wide - width(beneath) - AROUND_LABELS),
			body,
			edge,
		});
	}

	/** What an editor of an extension's writes into its lower edge, as the mode it is in, or that there is more below. */
	#below(border: string | undefined, tones: Tones): Line[] {
		const said = border ? stripTerminalSequences(border).replace(/─+/g, " ").replace(/\s+/g, " ").trim() : "";
		return said ? [[run(said, tones.faint)]] : [];
	}

	#hints(isWorking: boolean, kind: string | undefined): KeyHint[] {
		const look = this.#look;
		if (isWorking) {
			const toBackground = kind === "working" ? look.moveKey : undefined;
			const does = kind === "working" ? "stop" : "cancel";
			return [["esc", does], ...(toBackground ? [[toBackground, "to the background"] as const] : [])];
		}
		if (!look.isLanding || look.isWriting) return [];
		return [
			...(look.landing.home.tasks.length > 0 ? ([["↑↓", "a task"]] as const) : []),
			["/", "commands"],
			[look.key("app.tools.expand"), look.screen.toolOutputExpanded ? "less" : "more"],
		];
	}

	/** The session's task with the steps of its plan, or else its name or title. */
	#plan(tones: Tones, wide: number): Line {
		const plan = this.#look.plan;
		if (!plan) return [];
		const name = cut([run(plan.name, plan.isTitle ? tones.faint : tones.muted)], Math.max(8, Math.floor(wide / 3)));
		if (!plan.total) return name;
		const steps = squares(plan.done, plan.total);
		if (steps.includes("/")) return [...name, run(` ${steps}`, tones.done)];
		return [
			...name,
			run(" "),
			run("▪".repeat(plan.done), tones.done),
			run("▫".repeat(plan.total - plan.done), tones.faint),
		];
	}

	/** The model, whose account it runs on, how much it thinks, and how full its context is. */
	#model({ tones }: Paint, room: number): Line {
		const { known, motion } = this.#look;
		const model = known?.model;
		if (!model) return [];
		const { id, account, routed, thinking, share, isCompacted, isExperimental } = model;
		const pieces: Piece[] = [
			{ line: [run(id, tones.soft)], rank: 1 },
			...(routed ? [{ line: [run(` → ${routed}`, tones.muted)], rank: 2 }] : []),
			...(account ? [{ line: [run(` ${account}`, tones.muted)], rank: 4 }] : []),
			...(thinking ? [{ line: [run(` · ${thinking}`, tones.muted)], rank: 3 }] : []),
			...(isExperimental ? [{ line: [run(" · xp", tones.asks)], rank: 5 }] : []),
		];
		if (share !== undefined) {
			const full = share === null ? undefined : motion.glide("context", share, 600);
			const says = full === undefined ? "? full" : `${Math.round(full * 100)}% full`;
			const ink = full === undefined ? tones.muted : fuel(tones, full);
			pieces.push({ line: [run(" · ", tones.muted), run(says, ink)], rank: 0 });
			if (isCompacted) pieces.push({ line: [run(" (auto)", tones.faint)], rank: 6 });
		}
		const [kept] = fitting(pieces, [], room, 0);
		const line = kept.flatMap((piece) => piece.line);
		// The first piece that is left needs nothing before it.
		return kept.length === 1 && share !== undefined ? line.slice(1) : line;
	}

	/** A dialog of pi's or of an extension's in the hollow: one that asks burns amber, any other has the edge of a list. */
	#dialog(dialog: Component, wide: number): Row[] {
		const { paint } = this.#look;
		const { tones } = paint;
		const inner = wide - 2 * HOLLOW_SIDE;
		const component = held(dialog);
		if (component instanceof ExtensionSelectorComponent) return this.#selector(component, wide);
		if (component instanceof ExtensionInputComponent) {
			const { input, titleText } = component as unknown as {
				input: Component & { prompt: string };
				titleText: { text: string };
			};
			input.prompt = "";
			const field = input.render(Math.max(1, inner - PROMPT))[0] ?? "";
			return askingRows(
				tones,
				wide,
				titleText.text,
				[row([mark("❯ ", tones.asks), raw(field, inner - PROMPT)])],
				[
					["↵", "done"],
					["esc", "leave it"],
				],
			);
		}
		const lines = component.render(inner).map((line) => dressed(line, paint));
		let [from, to] = [0, lines.length];
		while (from < to && (isRule(lines[from]) || isEmpty(lines[from]))) from++;
		while (to > from && (isRule(lines[to - 1]) || isEmpty(lines[to - 1]))) to--;
		const isAsking = component instanceof ExtensionEditorComponent;
		this.#inside = {
			component,
			lineAt: (y) => (y >= 2 && y < 2 + to - from ? { x: HOLLOW_SIDE, y: y - 2 + from } : undefined),
			width: inner,
			height: lines.length,
		};
		return hollow(wide, {
			body: [blank(), ...lines.slice(from, to).map((line) => row([raw(line)])), blank()],
			edge: () => (isAsking ? tones.asks : mixed(tones.line, tones.accent, 0.35)),
		});
	}

	#selector(component: ExtensionSelectorComponent, wide: number): Row[] {
		const { motion, paint, screen } = this.#look;
		const data = component as unknown as SelectorData;
		return choosingRows(
			{ tones: paint.tones, motion, wide },
			{
				asks: data.titleText.text,
				answers: data.options,
				at: data.selectedIndex,
				most: Math.max(4, Math.min(12, screen.renderer.terminal.rows - 14)),
				pick: (index) => data.onSelectCallback(data.options[index] ?? ""),
			},
		);
	}
}

/**
 * Has pi's own lists look as the rest does: the answer you are on behind ❯, whoever draws the list, and in the dialogs
 * extensions open, a digit picks an answer.
 */
export function dressLists(paint: () => Paint | undefined): void {
	const selector = ExtensionSelectorComponent.prototype;
	const { handleInput } = selector;
	selector.handleInput = function (data: string) {
		const typed = decodePrintableKey(data) ?? data;
		const { options, onSelectCallback } = this as unknown as SelectorData;
		const picked = /^[1-9]$/.test(typed) ? options[Number(typed) - 1] : undefined;
		if (picked !== undefined && !matchesKey(data, "enter")) onSelectCallback.call(this, picked);
		else handleInput.call(this, data);
	};
	interface Item {
		value: string;
		label?: string;
	}
	const list = SelectList.prototype as unknown as {
		renderItem(item: Item, isSelected: boolean, width: number, about: string | undefined, column: number): string;
	};
	const { renderItem } = list;
	list.renderItem = function (item, isSelected, wide, about, column) {
		const kept = paint();
		if (!kept) return renderItem.call(this, item, isSelected, wide, about, column);
		const { tones, mode } = kept;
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

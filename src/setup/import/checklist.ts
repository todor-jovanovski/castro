// The list castro import shows: everything it found, grouped by where it comes from, to tick or untick.
import {
	type Component,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Sheet, type SheetLine } from "../../tui/hollow.ts";
import { cut, mark, run, toText } from "../../tui/ink.ts";
import { scrolled } from "../../tui/overlay-parts.ts";
import type { Paint } from "../../tui/tones.ts";
import { GROUP_TITLES, type ImportItem, type ImportPlan } from "./model.ts";

export interface ChecklistOptions {
	paint: () => Paint;
	/** The most rows it takes. */
	height: () => number;
	/** What you ticked, or nothing where you leave it. */
	done: (ticked: ImportItem[] | undefined) => void;
}

type Row = { kind: "group"; title: string } | { kind: "item"; index: number };

/** How many items a page goes by. */
const PAGE = 10;

export class ImportChecklist implements Component {
	readonly #items: readonly ImportItem[];
	readonly #ticked: boolean[];
	readonly #rows: Row[];
	readonly #plan: ImportPlan;
	readonly #options: ChecklistOptions;
	readonly #sheet = new Sheet();
	#selected = 0;
	#scroll = 0;
	#finished = false;

	constructor(plan: ImportPlan, options: ChecklistOptions) {
		this.#plan = plan;
		this.#items = plan.items;
		this.#ticked = plan.items.map((item) => item.ticked);
		this.#options = options;
		this.#rows = [];
		let group = "";
		plan.items.forEach((item, index) => {
			const title = GROUP_TITLES[`${item.source}-${item.scope}`];
			if (title !== group) this.#rows.push({ kind: "group", title });
			group = title;
			this.#rows.push({ kind: "item", index });
		});
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key), " ");
	}

	handleInput(data: string): void {
		if (this.#finished) return;
		if (matchesKey(data, "up")) this.#move(-1);
		else if (matchesKey(data, "down")) this.#move(1);
		else if (matchesKey(data, "pageUp")) this.#move(-PAGE);
		else if (matchesKey(data, "pageDown")) this.#move(PAGE);
		else if (matchesKey(data, "space")) this.#ticked[this.#selected] = !this.#ticked[this.#selected];
		else if (data === "a") this.#ticked.fill(true);
		else if (data === "n") this.#ticked.fill(false);
		else if (matchesKey(data, "enter")) this.#finish(this.#items.filter((_item, index) => this.#ticked[index]));
		else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#finish(undefined);
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { muted, faint } = paint.tones;
		const count = this.#ticked.filter(Boolean).length;
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "Import into Castro",
				right: paint.fg(muted, `${count} of ${this.#items.length} ticked`),
				keys: [
					["space", "ticks"],
					["a", "all"],
					["n", "none"],
					["↵", "import"],
					["esc", "cancel"],
				],
				most: this.#options.height(),
			},
			(inner, room) => {
				const said = (text: string) => wrapTextWithAnsi(paint.fg(faint, text), inner);
				const detail = this.#items[this.#selected]?.detail;
				const leftOut = this.#plan.leftOut.map((entry) => `${entry.what} (${entry.why})`).join("; ");
				const below = [
					...(detail ? ["", ...wrapTextWithAnsi(paint.fg(muted, detail), inner)] : []),
					...(leftOut ? ["", ...said(`Not imported: ${leftOut}.`)] : []),
				];
				const lines = this.#rows.map((each) => this.#line(paint, each, inner));
				const at = this.#rows.findIndex((each) => each.kind === "item" && each.index === this.#selected);
				const shown = scrolled(lines, at, Math.max(3, room - below.length - 2), this.#scroll);
				this.#scroll = shown.scroll;
				return ["", ...shown.rows, ...below, ""];
			},
		);
	}

	#line(paint: Paint, each: Row, width: number): SheetLine {
		const { text, soft, muted, faint, accent, done } = paint.tones;
		if (each.kind === "group") return paint.fg(muted, each.title);
		const { index } = each;
		const isHere = index === this.#selected;
		const isTicked = this.#ticked[index] === true;
		const line = [
			isHere ? mark("❯ ", accent) : mark("  "),
			run(isTicked ? "● " : "○ ", isTicked ? done : faint),
			run(this.#items[index]?.title ?? "", isHere ? text : soft, { bold: isHere }),
		];
		const go = () => {
			this.#selected = index;
		};
		return { text: toText(cut(line, width), paint.mode), go };
	}

	#move(delta: number): void {
		this.#selected = Math.min(this.#items.length - 1, Math.max(0, this.#selected + delta));
	}

	#finish(ticked: ImportItem[] | undefined): void {
		this.#finished = true;
		this.#options.done(ticked);
	}
}

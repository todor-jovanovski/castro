// The list castro import shows: everything it found, grouped by where it comes from, to tick or untick.
import { type Component, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { GROUP_TITLES, type ImportItem, type ImportPlan } from "./model.ts";

/** The styles of pi's settings lists, which the checklist takes on. */
export interface ChecklistTheme {
	label: (text: string, selected: boolean) => string;
	value: (text: string, selected: boolean) => string;
	description: (text: string) => string;
	cursor: string;
	hint: (text: string) => string;
}

type Row = { kind: "group"; title: string } | { kind: "item"; index: number };

export class ImportChecklist implements Component {
	readonly #items: readonly ImportItem[];
	readonly #ticked: boolean[];
	readonly #rows: Row[];
	readonly #theme: ChecklistTheme;
	readonly #plan: ImportPlan;
	readonly #maxRows: number;
	readonly #done: (ticked: ImportItem[] | undefined) => void;
	#selected = 0;
	#finished = false;

	constructor(
		plan: ImportPlan,
		theme: ChecklistTheme,
		maxRows: number,
		done: (ticked: ImportItem[] | undefined) => void,
	) {
		this.#plan = plan;
		this.#items = plan.items;
		this.#ticked = plan.items.map((item) => item.ticked);
		this.#theme = theme;
		this.#maxRows = Math.max(4, maxRows);
		this.#done = done;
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

	handleInput(data: string): void {
		if (this.#finished) return;
		if (matchesKey(data, "up")) this.#move(-1);
		else if (matchesKey(data, "down")) this.#move(1);
		else if (matchesKey(data, "pageUp")) this.#move(-this.#maxRows);
		else if (matchesKey(data, "pageDown")) this.#move(this.#maxRows);
		else if (matchesKey(data, "space")) this.#ticked[this.#selected] = !this.#ticked[this.#selected];
		else if (data === "a") this.#ticked.fill(true);
		else if (data === "n") this.#ticked.fill(false);
		else if (matchesKey(data, "enter")) this.#finish(this.#items.filter((_item, index) => this.#ticked[index]));
		else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#finish(undefined);
	}

	render(width: number): readonly string[] {
		const theme = this.#theme;
		const clip = (line: string) => truncateToWidth(line, width);
		const lines = [
			clip(theme.hint("Import into Castro: space ticks or unticks, a ticks all, n none, enter imports, esc cancels")),
			"",
		];
		const selectedRow = this.#rows.findIndex((row) => row.kind === "item" && row.index === this.#selected);
		const first = Math.min(
			Math.max(0, selectedRow - Math.floor(this.#maxRows / 2)),
			Math.max(0, this.#rows.length - this.#maxRows),
		);
		const visible = this.#rows.slice(first, first + this.#maxRows);
		if (first > 0) lines.push(clip(theme.description(`  ↑ ${first} more`)));
		for (const row of visible) {
			if (row.kind === "group") {
				lines.push(clip(theme.description(row.title)));
				continue;
			}
			const selected = row.index === this.#selected;
			const item = this.#items[row.index];
			const box = theme.value(this.#ticked[row.index] ? "[x]" : "[ ]", selected);
			lines.push(clip(`${selected ? theme.cursor : "  "}${box} ${theme.label(item?.title ?? "", selected)}`));
		}
		const below = this.#rows.length - first - visible.length;
		if (below > 0) lines.push(clip(theme.description(`  ↓ ${below} more`)));

		const detail = this.#items[this.#selected]?.detail;
		if (detail) lines.push("", ...wrapTextWithAnsi(theme.description(detail), width));
		if (this.#plan.leftOut.length > 0) {
			const leftOut = this.#plan.leftOut.map((entry) => `${entry.what} (${entry.why})`).join("; ");
			lines.push("", ...wrapTextWithAnsi(theme.description(`Not imported: ${leftOut}.`), width));
		}
		const count = this.#ticked.filter(Boolean).length;
		lines.push("", clip(theme.hint(`${count} of ${this.#items.length} ticked`)));
		return lines;
	}

	#move(delta: number): void {
		this.#selected = Math.min(this.#items.length - 1, Math.max(0, this.#selected + delta));
	}

	#finish(ticked: ImportItem[] | undefined): void {
		this.#finished = true;
		this.#done(ticked);
	}
}

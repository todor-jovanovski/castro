// The review picker in the agent (docs/phase-3-plan.md step 5), which /review and the global shortcut open: the last
// turn, selected, then the session, the task, and the earlier turns, newest first, each by the first line of what
// started it, its time and how many files it changed, under their session's heading when the task spans several.
// Enter opens one in the editor's diffview; u undoes a whole turn, once you confirm.
import { type Component, decodePrintableKey, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TurnRecord } from "../checkpoints/checkpoints.ts";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { ago } from "../tui/meters.ts";
import { scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/palette.ts";

/** What a review can show. */
export type ReviewTarget =
	| { kind: "last"; title: string; base: string; time: number; running: boolean; turn?: TurnRecord }
	| { kind: "session"; base: string; turns: number; time: number }
	| { kind: "task"; name: string; base: string; turns: number; sessions: number; time: number }
	| { kind: "turn"; turn: TurnRecord };

export type ReviewRow = { kind: "heading"; text: string } | { kind: "target"; target: ReviewTarget };

export interface ReviewViewOptions {
	rows: ReviewRow[];
	paint: () => Paint;
	requestRender: () => void;
	height: () => number;
	/** Opens a review in the editor, closing the picker. */
	open: (target: ReviewTarget) => void;
	/** Undoes a turn, once you confirm, closing the picker. */
	undo: (turn: TurnRecord) => void;
	close: () => void;
	now?: () => number;
}

/** The turn a target undoes, if it is one that can be undone. */
export function undoable(target: ReviewTarget): TurnRecord | undefined {
	if (target.kind === "turn") return target.turn;
	if (target.kind === "last" && !target.running) return target.turn;
	return undefined;
}

const plural = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

export class ReviewView implements Component {
	readonly #options: ReviewViewOptions;
	readonly #now: () => number;
	readonly #targets: ReviewTarget[];
	#selected = 0;
	#scroll = 0;

	constructor(options: ReviewViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#targets = options.rows.flatMap((row) => (row.kind === "target" ? [row.target] : []));
	}

	invalidate(): void {}

	get selected(): ReviewTarget | undefined {
		return this.#targets[this.#selected];
	}

	handleInput(data: string): void {
		const typed = decodePrintableKey(data) ?? data;
		const target = this.selected;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up") || typed === "k") this.#selected = Math.max(0, this.#selected - 1);
		else if (matchesKey(data, "down") || typed === "j")
			this.#selected = Math.min(this.#targets.length - 1, this.#selected + 1);
		else if (matchesKey(data, "enter") && target) this.#options.open(target);
		else if (typed === "u" && target) {
			const turn = undoable(target);
			if (turn) this.#options.undo(turn);
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		return framed(paint, width, (inner) => this.#content(paint, inner, this.#options.height() - 2));
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		const { iris, highlightMed } = paint.colors;
		const header = overlayHeader(paint, width, "review");
		const target = this.selected;
		const keys: [string, string][] = [["enter", "review in the editor"]];
		if (target && undoable(target)) keys.push(["u", "undo the turn"]);
		keys.push(["q", "close"]);
		const footer = [paint.fg(highlightMed, "─".repeat(width)), ...keyHints(paint, width, keys)];
		const room = Math.max(1, rows - header.length - footer.length);
		const selected = target;
		const lines = this.#options.rows.map((row) =>
			row.kind === "heading"
				? { text: ` ${paint.style(row.text, { fg: iris, bold: true })}`, selected: false }
				: { text: this.#line(paint, row.target, width, row.target === selected), selected: row.target === selected },
		);
		const shown = scrolled(
			lines,
			lines.findIndex((line) => line.selected),
			room,
			this.#scroll,
		);
		this.#scroll = shown.scroll;
		const list = shown.rows.map((line) => line.text);
		while (list.length < room) list.push("");
		return [...header, ...list, ...footer].map((line) => truncateToWidth(line, width, ""));
	}

	#line(paint: Paint, target: ReviewTarget, width: number, selected: boolean): string {
		const { iris, text, subtle, muted, gold } = paint.colors;
		const now = this.#now();
		const [label, facts] = describe(target, now);
		const mark = selected ? paint.fg(iris, "▌") : " ";
		const right = facts
			.map((fact) => (fact === "under way" ? paint.fg(gold, fact) : paint.fg(muted, fact)))
			.join(paint.fg(muted, " · "));
		const lead = ` ${mark} `;
		const room = Math.max(10, width - visibleWidth(lead) - visibleWidth(right) - 2);
		const shown = paint.style(truncateToWidth(label, room, "…"), { fg: selected ? text : subtle, bold: selected });
		const left = `${lead}${shown}`;
		return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}
}

/** A target's label and the facts beside it. */
function describe(target: ReviewTarget, now: number): [string, string[]] {
	switch (target.kind) {
		case "last":
			return [
				`last turn: ${target.title}`,
				target.running ? ["under way"] : [plural(target.turn?.files ?? 0, "file"), `${ago(target.time, now)} ago`],
			];
		case "session":
			return ["this session", [plural(target.turns, "turn"), `started ${ago(target.time, now)} ago`]];
		case "task":
			return [
				`task ${target.name}`,
				[
					plural(target.turns, "turn"),
					...(target.sessions > 1 ? [`in ${target.sessions} sessions`] : []),
					`started ${ago(target.time, now)} ago`,
				],
			];
		case "turn":
			return [target.turn.title, [plural(target.turn.files, "file"), `${ago(target.turn.ended, now)} ago`]];
	}
}

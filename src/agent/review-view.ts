// The review picker in the agent (docs/phase-3-plan.md step 5), which /review and the global shortcut open: the last
// turn, selected, then the session, the task, and the earlier turns, newest first, each by the first line of what
// started it, its time and how many files it changed, under their session's heading when the task spans several.
// Enter opens one in the editor's diffview; u undoes a whole turn, once you confirm.
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { TurnRecord } from "../checkpoints/checkpoints.ts";
import { type KeyHint, Sheet } from "../tui/hollow.ts";
import { ago } from "../tui/meters.ts";
import { listRow, named, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/tones.ts";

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
	readonly #sheet = new Sheet();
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

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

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
		const target = this.selected;
		const keys: KeyHint[] = [["↵", "review in the editor"]];
		if (target && undoable(target)) keys.push(["u", "undo the turn"]);
		keys.push(["esc", "close"]);
		return this.#sheet.draw(paint, width, { title: "Review", keys, most: this.#options.height() }, (inner, room) => {
			const lines = this.#options.rows.map((row) =>
				row.kind === "heading"
					? { text: paint.fg(paint.tones.muted, row.text), isHere: false }
					: {
							text: this.#line(paint, row.target, inner, row.target === target),
							isHere: row.target === target,
							go: () => {
								this.#selected = this.#targets.indexOf(row.target);
							},
						},
			);
			const here = lines.findIndex((line) => line.isHere);
			const shown = scrolled(lines, here, Math.max(1, room - 2), this.#scroll);
			this.#scroll = shown.scroll;
			return ["", ...shown.rows, ""];
		});
	}

	#line(paint: Paint, target: ReviewTarget, width: number, isHere: boolean): string {
		const { faint, asks } = paint.tones;
		const [label, facts] = describe(target, this.#now());
		const said = facts.map((fact) => paint.fg(fact === "under way" ? asks : faint, fact));
		return listRow(paint, width, isHere, named(paint, label, isHere), said.join(paint.fg(faint, " · ")));
	}
}

/** A target's label and the facts beside it. */
function describe(target: ReviewTarget, now: number): [string, string[]] {
	switch (target.kind) {
		case "last":
			return [
				`Last turn: ${target.title}`,
				target.running ? ["under way"] : [plural(target.turn?.files ?? 0, "file"), `${ago(target.time, now)} ago`],
			];
		case "session":
			return ["This session", [plural(target.turns, "turn"), `started ${ago(target.time, now)} ago`]];
		case "task":
			return [
				`Task ${target.name}`,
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

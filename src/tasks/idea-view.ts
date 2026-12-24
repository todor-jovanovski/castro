// /idea in the agent (the spec's "Ideas"): the project's open ideas, then the general ones. Enter takes one up, drafting
// its text into the message editor; n adds one, e opens one in the editor, x marks one done and d deletes one after one
// confirmation. a shows those taken up or done, from which o opens one again.
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type KeyHint, Sheet, type SheetLine } from "../tui/hollow.ts";
import { ago } from "../tui/meters.ts";
import { Motion } from "../tui/motion.ts";
import { Asker, listRow, Notes, named, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/tones.ts";
import type { Idea } from "./ideas.ts";
import type { ActionDone } from "./task-view.ts";

export interface IdeaListSource {
	/** The project's ideas, then the general ones, whatever their status. */
	ideas(): Idea[];
	watch(changed: () => void): () => void;
}

export interface IdeaActions {
	takeUp(idea: Idea): Promise<ActionDone>;
	add(text: string): Promise<ActionDone>;
	edit(idea: Idea): Promise<ActionDone>;
	done(idea: Idea): Promise<ActionDone>;
	delete(idea: Idea): Promise<ActionDone>;
	reopen(idea: Idea): Promise<ActionDone>;
}

export interface IdeaViewOptions {
	source: IdeaListSource;
	actions: IdeaActions;
	/** The project's name, or undefined where ideas are general. */
	project: string | undefined;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	now?: () => number;
}

type Row = { kind: "heading"; text: string } | { kind: "idea"; idea: Idea };

export class IdeaView implements Component {
	readonly #options: IdeaViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #notes: Notes;
	readonly #asker = new Asker();
	readonly #stopWatching: () => void;
	#ideas: Idea[] = [];
	#rows: Row[] = [];
	#closed = false;
	#selected: string | undefined;
	#scroll = 0;
	#busy = false;

	constructor(options: IdeaViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#notes = new Notes(this.#motion);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
	}

	dispose(): void {
		this.#stopWatching();
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	#refresh(): void {
		const all = this.#options.source.ideas();
		this.#ideas = all.filter((idea) => (idea.status === "open") !== this.#closed);
		const own = this.#ideas.filter((idea) => !idea.general);
		const general = this.#ideas.filter((idea) => idea.general);
		this.#rows = [
			...(own.length > 0 && general.length > 0
				? [{ kind: "heading" as const, text: this.#options.project ?? "" }]
				: []),
			...own.map((idea) => ({ kind: "idea" as const, idea })),
			...(general.length > 0 ? [{ kind: "heading" as const, text: "For every project" }] : []),
			...general.map((idea) => ({ kind: "idea" as const, idea })),
		];
		const ordered = this.#ordered();
		if (!ordered.some((idea) => idea.id === this.#selected)) this.#selected = ordered[0]?.id;
	}

	#ordered(): Idea[] {
		return this.#rows.flatMap((row) => (row.kind === "idea" ? [row.idea] : []));
	}

	get selected(): Idea | undefined {
		return this.#ideas.find((idea) => idea.id === this.#selected);
	}

	#move(step: number): void {
		const ordered = this.#ordered();
		if (ordered.length === 0) return;
		const index = Math.max(
			0,
			ordered.findIndex((idea) => idea.id === this.#selected),
		);
		this.#selected = ordered[Math.min(ordered.length - 1, Math.max(0, index + step))]?.id;
	}

	#act(run: () => Promise<ActionDone>): void {
		if (this.#busy) return;
		this.#busy = true;
		void run()
			.then(
				(done) => {
					if (done.close) this.#options.close();
					else if (done.said) this.#notes.say(done.said);
				},
				(error: Error) => this.#notes.say(error.message, true),
			)
			.finally(() => {
				this.#busy = false;
				this.#refresh();
				this.#options.requestRender();
			});
	}

	handleInput(data: string): void {
		if (this.#asker.handleInput(data)) {
			this.#options.requestRender();
			return;
		}
		const typed = decodePrintableKey(data) ?? data;
		const idea = this.selected;
		const { actions } = this.#options;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "a") {
			this.#closed = !this.#closed;
			this.#selected = undefined;
			this.#refresh();
		} else if (typed === "n")
			this.#asker.text("new idea", "", (text) => {
				if (text) this.#act(() => actions.add(text));
			});
		else if (idea) {
			if (matchesKey(data, "enter") && !this.#closed) this.#act(() => actions.takeUp(idea));
			else if (typed === "o" && this.#closed) this.#act(() => actions.reopen(idea));
			else if (typed === "e") this.#act(() => actions.edit(idea));
			else if (typed === "x" && idea.status !== "done") this.#act(() => actions.done(idea));
			else if (typed === "d")
				this.#asker.yes(`Delete the idea "${idea.title}"?`, () => this.#act(() => actions.delete(idea)));
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { project, source, height } = this.#options;
		const open = source.ideas().filter((idea) => idea.status === "open").length;
		const keys: KeyHint[] = this.#closed
			? [
					["o", "open again"],
					["e", "edit"],
					["x", "done"],
					["d", "delete"],
					["a", "open ones"],
					["esc", "close"],
				]
			: [
					["↵", "take up"],
					["n", "new"],
					["e", "edit"],
					["x", "done"],
					["d", "delete"],
					["a", "taken up or done"],
					["esc", "close"],
				];
		return this.#sheet.draw(
			paint,
			width,
			{
				title: this.#closed ? "Ideas taken up or done" : "Ideas",
				right: paint.fg(paint.tones.muted, `${project ? `${project} · ` : ""}${open} open`),
				keys: this.#asker.keys ?? keys,
				said: this.#notes.text(paint),
				most: height(),
			},
			(inner, room) => {
				const asks = this.#asker.lines(paint, inner);
				return ["", ...this.#list(paint, inner, Math.max(2, room - 2 - asks.length)), ...asks, ""];
			},
		);
	}

	#list(paint: Paint, width: number, room: number): SheetLine[] {
		const { soft, faint, muted } = paint.tones;
		if (this.#rows.length === 0)
			return this.#closed
				? [paint.fg(soft, "No ideas taken up or done.")]
				: [paint.fg(soft, "No open ideas."), paint.fg(faint, "n adds one, as /idea <text> and castro idea <text> do.")];
		const now = this.#now();
		const lines = this.#rows.map((row) =>
			row.kind === "heading"
				? { text: paint.fg(muted, row.text) }
				: {
						id: row.idea.id,
						text: this.#line(paint, row.idea, width, now),
						go: () => {
							this.#selected = row.idea.id;
						},
					},
		);
		const selected = lines.findIndex((line) => "id" in line && line.id === this.#selected);
		const shown = scrolled(lines, selected, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows;
	}

	#line(paint: Paint, idea: Idea, width: number, now: number): string {
		const { muted, faint } = paint.tones;
		const status =
			idea.status === "open"
				? ""
				: `${idea.status === "taken" ? "taken up" : "done"}${idea.tasks.length > 0 ? ` by ${idea.tasks.join(", ")}` : ""}`;
		const title = idea.title || idea.text.split("\n")[0] || "";
		return listRow(
			paint,
			width,
			idea.id === this.#selected,
			named(paint, title, idea.id === this.#selected),
			`${status ? `${paint.fg(muted, status)}  ` : ""}${paint.fg(faint, `${ago(idea.added, now)} ago`)}`,
		);
	}
}

// /idea in the agent (the spec's "Ideas"): the project's open ideas, then the general ones. Enter takes one up, drafting
// its text into the message editor; n adds one, e opens one in the editor, x marks one done and d deletes one after one
// confirmation. a shows those taken up or done, from which o opens one again.
import { type Component, decodePrintableKey, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { ago } from "../tui/meters.ts";
import { Frames } from "../tui/motion.ts";
import { Asker, Notes, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/palette.ts";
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
	readonly #now: () => number;
	readonly #frames: Frames;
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
		this.#frames = new Frames(options.requestRender, this.#now);
		this.#notes = new Notes(this.#frames, this.#now);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
	}

	dispose(): void {
		this.#stopWatching();
		this.#frames.dispose();
	}

	invalidate(): void {}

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
			...(general.length > 0 ? [{ kind: "heading" as const, text: "general" }] : []),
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
		return framed(paint, width, (inner) => this.#content(paint, inner, this.#options.height() - 2));
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		const now = this.#now();
		const { subtle, muted, highlightMed, iris } = paint.colors;
		const count = this.#options.source.ideas().filter((idea) => idea.status === "open").length;
		const header = overlayHeader(
			paint,
			width,
			this.#closed ? "ideas taken up or done" : "ideas",
			paint.fg(subtle, `${this.#options.project ? `${this.#options.project} · ` : ""}${count} open`),
		);
		const keys = this.#closed
			? keyHints(paint, width, [
					["o", "open again"],
					["e", "edit"],
					["x", "done"],
					["d", "delete"],
					["a", "open ones"],
					["q", "close"],
				])
			: keyHints(paint, width, [
					["enter", "take up"],
					["n", "new"],
					["e", "edit"],
					["x", "done"],
					["d", "delete"],
					["a", "taken up or done"],
					["q", "close"],
				]);
		const footer = [
			paint.fg(highlightMed, "─".repeat(width)),
			...(this.#asker.render(paint, width) ?? [...this.#notes.render(paint, width), ...keys]),
		];
		const room = Math.max(2, rows - header.length - footer.length);
		let body: string[];
		if (this.#rows.length === 0) {
			body = [
				"",
				`   ${paint.fg(subtle, this.#closed ? "No ideas taken up or done." : "No open ideas.")}`,
				`   ${paint.fg(muted, this.#closed ? "" : "n adds one, as /idea <text> and castro idea <text> do.")}`,
			];
		} else {
			const lines = this.#rows.map((row) =>
				row.kind === "heading"
					? { text: ` ${paint.style(row.text, { fg: iris, bold: true })}` }
					: { id: row.idea.id, text: this.#line(paint, row.idea, width, now) },
			);
			const selected = lines.findIndex((line) => "id" in line && line.id === this.#selected);
			const shown = scrolled(lines, selected, room, this.#scroll);
			this.#scroll = shown.scroll;
			body = shown.rows.map((line) => line.text);
		}
		while (body.length < room) body.push("");
		return [...header, ...body.slice(0, room), ...footer].map((line) => truncateToWidth(line, width, ""));
	}

	#line(paint: Paint, idea: Idea, width: number, now: number): string {
		const { iris, text, subtle, muted, foam } = paint.colors;
		const selected = idea.id === this.#selected;
		const mark = selected ? paint.fg(iris, "▌") : " ";
		const status =
			idea.status === "open"
				? ""
				: `${idea.status === "taken" ? "taken up" : "done"}${idea.tasks.length > 0 ? ` by ${idea.tasks.join(", ")}` : ""}`;
		const right = `${status ? `${paint.fg(foam, status)}  ` : ""}${paint.fg(muted, `${ago(idea.added, now)} ago`)}`;
		const lead = ` ${mark} `;
		const room = Math.max(10, width - visibleWidth(lead) - visibleWidth(right) - 2);
		const title = idea.title || idea.text.split("\n")[0] || "";
		const shown = paint.style(truncateToWidth(title, room, "…"), { fg: selected ? text : subtle, bold: selected });
		const left = `${lead}${shown}`;
		return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}
}

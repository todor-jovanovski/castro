// /task in the agent (the spec's "Tasks and sessions"): the project's open tasks, the session's own first, then by when
// they were last worked on, stale ones marked, each with its goal, progress, branches and the open sessions on it.
// Enter makes one the session's task, n creates one, r renames, f finishes, e opens its task state in the editor, d
// deletes one after one confirmation, and a shows the finished ones, from which o reopens one.
import { type Component, decodePrintableKey, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { ago } from "../tui/meters.ts";
import { Frames } from "../tui/motion.ts";
import { Asker, Notes, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/palette.ts";
import { asTaskName, goal, isStale, progress, type Task } from "./tasks.ts";

export interface TaskListSource {
	/** The project's tasks, open and finished. */
	tasks(): Task[];
	/** The session's task, by its id. */
	current(): string | undefined;
	/** How many open sessions other than this one work on a task. */
	sessionsOn(task: Task): number;
	/** Calls back when the tasks may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
}

/** What an action did: whether the overlay is done, and what to say if it stays. */
export interface ActionDone {
	close?: boolean;
	said?: string;
}

export interface TaskActions {
	use(task: Task): Promise<ActionDone>;
	create(name: string, goal: string): Promise<ActionDone>;
	rename(task: Task, name: string): Promise<ActionDone>;
	finish(task: Task): Promise<ActionDone>;
	edit(task: Task): Promise<ActionDone>;
	delete(task: Task): Promise<ActionDone>;
	reopen(task: Task): Promise<ActionDone>;
}

export interface TaskViewOptions {
	source: TaskListSource;
	actions: TaskActions;
	project: string;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	now?: () => number;
}

export class TaskView implements Component {
	readonly #options: TaskViewOptions;
	readonly #now: () => number;
	readonly #frames: Frames;
	readonly #notes: Notes;
	readonly #asker = new Asker();
	readonly #stopWatching: () => void;
	#tasks: Task[] = [];
	#finished = false;
	#selected: string | undefined;
	#scroll = 0;
	#busy = false;

	constructor(options: TaskViewOptions) {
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

	/** The tasks shown: the open ones, the session's first, or the finished ones, the latest first. */
	#refresh(): void {
		const current = this.#options.source.current();
		const all = this.#options.source.tasks();
		this.#tasks = this.#finished
			? all.filter((task) => task.status === "finished").sort((a, b) => (b.finished ?? 0) - (a.finished ?? 0))
			: all
					.filter((task) => task.status === "open")
					.sort((a, b) => Number(b.id === current) - Number(a.id === current) || b.worked - a.worked);
		if (!this.#tasks.some((task) => task.id === this.#selected)) this.#selected = this.#tasks[0]?.id;
	}

	get selected(): Task | undefined {
		return this.#tasks.find((task) => task.id === this.#selected);
	}

	#move(step: number): void {
		if (this.#tasks.length === 0) return;
		const index = Math.max(
			0,
			this.#tasks.findIndex((task) => task.id === this.#selected),
		);
		this.#selected = this.#tasks[Math.min(this.#tasks.length - 1, Math.max(0, index + step))]?.id;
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
		const task = this.selected;
		const { actions } = this.#options;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "a") {
			this.#finished = !this.#finished;
			this.#selected = undefined;
			this.#refresh();
		} else if (typed === "n" && !this.#finished) this.#askNew();
		else if (task && this.#finished) {
			if (typed === "o") this.#act(() => actions.reopen(task));
			else if (typed === "e") this.#act(() => actions.edit(task));
			else if (typed === "d")
				this.#asker.yes(`Delete the finished task ${task.name}?`, () => this.#act(() => actions.delete(task)));
		} else if (task) {
			if (matchesKey(data, "enter")) this.#act(() => actions.use(task));
			else if (typed === "r")
				this.#asker.text("new name", task.name, (name) => {
					if (name) this.#act(() => actions.rename(task, asTaskName(name)));
				});
			else if (typed === "f") this.#act(() => actions.finish(task));
			else if (typed === "e") this.#act(() => actions.edit(task));
			else if (typed === "d")
				this.#asker.yes(`Delete the task ${task.name}?`, () => this.#act(() => actions.delete(task)));
		}
		this.#options.requestRender();
	}

	#askNew(): void {
		this.#asker.text("new task's name", "", (typed) => {
			const name = asTaskName(typed);
			if (!name) return;
			this.#asker.text(`${name}'s goal, in one line`, "", (goalText) =>
				this.#act(() => this.#options.actions.create(name, goalText)),
			);
			this.#options.requestRender();
		});
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		return framed(paint, width, (inner) => this.#content(paint, inner, this.#options.height() - 2));
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		const now = this.#now();
		const { subtle, muted, highlightMed } = paint.colors;
		const open = this.#options.source.tasks().filter((task) => task.status === "open").length;
		const header = overlayHeader(
			paint,
			width,
			this.#finished ? "finished tasks" : "tasks",
			paint.fg(subtle, `${this.#options.project} · ${open} open`),
		);
		const keys = this.#finished
			? keyHints(paint, width, [
					["o", "reopen"],
					["e", "edit"],
					["d", "delete"],
					["a", "open ones"],
					["q", "close"],
				])
			: keyHints(paint, width, [
					["enter", "work on"],
					["n", "new"],
					["r", "rename"],
					["f", "finish"],
					["e", "edit"],
					["d", "delete"],
					["a", "finished"],
					["q", "close"],
				]);
		const footer = [
			paint.fg(highlightMed, "─".repeat(width)),
			...(this.#asker.render(paint, width) ?? [...this.#notes.render(paint, width), ...keys]),
		];
		const room = Math.max(2, rows - header.length - footer.length);
		let body: string[];
		if (this.#tasks.length === 0) {
			body = [
				"",
				`   ${paint.fg(subtle, this.#finished ? "No finished tasks." : "No open tasks.")}`,
				`   ${paint.fg(muted, this.#finished ? "" : "n creates one, and the agent creates one as work with a goal starts.")}`,
			];
		} else {
			const lines = this.#tasks.flatMap((task) => this.#rows(paint, task, width, now));
			// Its second line in view, with its first above it.
			const first = lines.findIndex((line) => line.id === this.#selected);
			const shown = scrolled(lines, first === -1 ? -1 : first + 1, room, this.#scroll);
			this.#scroll = shown.scroll;
			body = shown.rows.map((line) => line.text);
		}
		while (body.length < room) body.push("");
		return [...header, ...body.slice(0, room), ...footer].map((line) => truncateToWidth(line, width, ""));
	}

	/** A task's two lines: its name, progress and marks, then its goal or outcome, branches and sessions. */
	#rows(paint: Paint, task: Task, width: number, now: number): { id?: string; text: string }[] {
		const { iris, text, subtle, muted, gold, foam, pine } = paint.colors;
		const selected = task.id === this.#selected;
		const current = task.id === this.#options.source.current();
		const mark = selected ? paint.fg(iris, "▌") : " ";
		const { done, total } = progress(task);
		const marks = [
			total > 0 ? paint.fg(foam, `${done}/${total}`) : "",
			current ? paint.fg(iris, "this session's") : "",
			isStale(task, now) ? paint.fg(gold, "stale") : "",
		]
			.filter(Boolean)
			.join("  ");
		const when = this.#finished
			? `finished ${ago(task.finished ?? task.worked, now)} ago`
			: `${ago(task.worked, now)} ago`;
		const left = ` ${mark} ${paint.style(task.name, { fg: selected ? text : subtle, bold: selected })}  ${marks}`;
		const right = paint.fg(muted, when);
		const first = `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
		const others = this.#options.source.sessionsOn(task);
		const about = this.#finished ? (task.state.sections.outcome ?? goal(task)) : goal(task) || "no goal yet";
		const details = [
			task.branches.length > 0 ? paint.fg(pine, task.branches.join(", ")) : "",
			others > 0 ? paint.fg(foam, `${others} open ${others === 1 ? "session" : "sessions"}`) : "",
		]
			.filter(Boolean)
			.join(paint.fg(muted, " · "));
		const second = `     ${paint.fg(muted, truncateToWidth(about, Math.max(10, width - 8 - visibleWidth(details)), "…"))}${details ? `  ${details}` : ""}`;
		return [
			{ id: task.id, text: first },
			{ id: undefined, text: second },
		];
	}
}

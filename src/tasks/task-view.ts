// /task in the agent (the spec's "Tasks and sessions"): the project's open tasks, the session's own first, then by when
// they were last worked on, stale ones marked, each with its goal, progress, branches and the open sessions on it.
// Enter makes one the session's task, n creates one, r renames, f finishes, e opens its task state in the editor, d
// deletes one after one confirmation, and a shows the finished ones, from which o reopens one.
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type KeyHint, Sheet, type SheetLine } from "../tui/hollow.ts";
import { type Line, mark, run } from "../tui/ink.ts";
import { ago } from "../tui/meters.ts";
import { Motion } from "../tui/motion.ts";
import { Asker, listRow, Notes, named, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/tones.ts";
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
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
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
		const { muted } = paint.tones;
		const open = this.#options.source.tasks().filter((task) => task.status === "open").length;
		const keys: KeyHint[] = this.#finished
			? [
					["o", "reopen"],
					["e", "edit"],
					["d", "delete"],
					["a", "open ones"],
					["esc", "close"],
				]
			: [
					["↵", "work on it"],
					["n", "new"],
					["r", "rename"],
					["f", "finish"],
					["e", "edit"],
					["d", "delete"],
					["a", "finished"],
					["esc", "close"],
				];
		return this.#sheet.draw(
			paint,
			width,
			{
				title: this.#finished ? "Finished tasks" : "Tasks",
				right: paint.fg(muted, `${this.#options.project} · ${open} open`),
				keys: this.#asker.keys ?? keys,
				said: this.#notes.text(paint),
				most: this.#options.height(),
			},
			(inner, room) => {
				const asks = this.#asker.lines(paint, inner);
				return ["", ...this.#list(paint, inner, Math.max(2, room - 2 - asks.length)), ...asks, ""];
			},
		);
	}

	#list(paint: Paint, width: number, room: number): SheetLine[] {
		const { soft, faint } = paint.tones;
		if (this.#tasks.length === 0)
			return this.#finished
				? [paint.fg(soft, "No finished tasks.")]
				: [
						paint.fg(soft, "No open tasks."),
						paint.fg(faint, "n creates one, and the agent creates one as work with a goal starts."),
					];
		const now = this.#now();
		const lines = this.#tasks.flatMap((task) => this.#rows(paint, task, width, now));
		// Its second line in view, with its first above it.
		const first = lines.findIndex((line) => line.id === this.#selected);
		const shown = scrolled(lines, first === -1 ? -1 : first + 1, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows;
	}

	/** A task's two lines: its name, its plan and marks, then its goal or outcome, with its branches and sessions. */
	#rows(paint: Paint, task: Task, width: number, now: number): { id?: string; text: string; go: () => void }[] {
		const { muted, faint, accent, asks, done: fresh, works } = paint.tones;
		const isHere = task.id === this.#selected;
		const { done, total } = progress(task);
		const says: Line = [...named(paint, task.name, isHere)];
		if (total > 0) says.push(run(`  ${done}/${total}`, done === total ? fresh : muted));
		if (task.id === this.#options.source.current()) says.push(run("  this session's", accent));
		if (isStale(task, now)) says.push(run("  stale", asks));
		const when = this.#finished
			? `finished ${ago(task.finished ?? task.worked, now)} ago`
			: `${ago(task.worked, now)} ago`;
		const others = this.#options.source.sessionsOn(task);
		const about = this.#finished ? (task.state.sections.outcome ?? goal(task)) : goal(task) || "no goal yet";
		const facts = [
			others > 0 ? paint.fg(works, `${others} open ${others === 1 ? "session" : "sessions"}`) : "",
			task.branches.length > 0 ? paint.fg(faint, task.branches.join(", ")) : "",
		].filter(Boolean);
		const go = () => {
			this.#selected = task.id;
		};
		const second: Line = [mark("  "), run(about, isHere ? muted : faint)];
		return [
			{ id: task.id, text: listRow(paint, width, isHere, says, paint.fg(faint, when)), go },
			{ text: listRow(paint, width, false, second, facts.join("  ")), go },
		];
	}
}

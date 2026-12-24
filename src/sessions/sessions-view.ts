// The orchestrator's screen (CONTEXT.md, "Orchestrator"): every open session by workspace, those waiting for you first,
// each with its state, title, what it does and its model, under the limit windows; Enter goes to a session, s stops
// it, m sends it a message. Below each project's sessions, dimmed, its open tasks no open session works on: Enter starts
// an agent on one, and n creates a task, both asking for the path the agent starts in. It is one pi-tui component,
// which castro sessions shows full screen, in a herdr popup or any terminal, and the agent's /sessions shows over its
// transcript.
//
// What moves in it: a session's state flashes as it changes and a new one comes out of the dark, the light of one that
// works breathes, and the limit windows' bars glide to their numbers. Frames run only while one of them moves.
import {
	type Color,
	type Component,
	decodePrintableKey,
	type Input,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { asTaskName, goal, type Task, taskLabel } from "../tasks/tasks.ts";
import { type KeyHint, Sheet, type SheetLine } from "../tui/hollow.ts";
import { cut, type Line, mark, run, spread, toText, width as widthOf } from "../tui/ink.ts";
import { Motion } from "../tui/motion.ts";
import { fieldOf, Notes, scrolled } from "../tui/overlay-parts.ts";
import { ago } from "../tui/times.ts";
import { mixed, type Paint } from "../tui/tones.ts";
import { meterLines } from "../tui/usage-meters.ts";
import type { ProviderLimits } from "../usage/limit-windows.ts";
import type { SessionAnswer } from "./commands.ts";
import type { OpenSessionRecord } from "./open-sessions.ts";
import { type OverviewRow, overviewRows, type ProjectTasks, titleOf, waitingCount } from "./overview.ts";

export interface SessionsSource {
	sessions(): OpenSessionRecord[];
	/** The limit windows of every provider with any. */
	limits(): ProviderLimits[];
	/** Every project's open tasks. */
	tasks?(): ProjectTasks[];
	/** Calls back when any may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
}

/** What an agent starts on: an open task, or a new one, of the project it names if any. */
export type TaskTarget =
	| { kind: "task"; task: Task; project: ProjectTasks }
	| { kind: "new"; name: string; goal: string; project?: string; main?: string };

export interface SessionActions {
	/** Goes to a session; says whether the view is done, and what to tell you if it stays. */
	go(record: OpenSessionRecord): Promise<{ close: boolean; said?: string }>;
	stop(record: OpenSessionRecord): Promise<SessionAnswer>;
	message(record: OpenSessionRecord, text: string): Promise<SessionAnswer>;
	/** Where an agent on a task starts unless you say otherwise. */
	placeFor?(target: TaskTarget): string;
	/** Starts an agent on a task at a path; says whether the view is done, and what to tell you if it stays. */
	start?(target: TaskTarget, path: string): Promise<{ close: boolean; said?: string }>;
}

export interface SessionsViewOptions {
	source: SessionsSource;
	actions: SessionActions;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	/** How many rows the view may take. */
	height: () => number;
	/** Whether it takes them all, as full screen. */
	fills?: boolean;
	/** The pid of the agent showing the view over its transcript, whose session is marked as this one. */
	here?: number;
	now?: () => number;
}

const FLASH_MS = 1400;
const APPEAR_MS = 500;
/** How much room what a row is needs at least, and from how much on what it does stands beside that. */
const ROOM_FOR_ONE = 18;
const ROOM_FOR_BOTH = 40;

/** What a row is, by which the selection stays on it as the list reorders. */
function keyOf(row: OverviewRow): string | undefined {
	if (row.kind === "session") return `s${row.record.pid}`;
	if (row.kind === "task") return `t${row.task.project}|${row.task.id}`;
	return undefined;
}

type Asking =
	| { kind: "message"; record: OpenSessionRecord; field: Input }
	| { kind: "name"; project?: string; main?: string; field: Input }
	| { kind: "goal"; name: string; project?: string; main?: string; field: Input }
	| { kind: "path"; target: TaskTarget; field: Input };

function homeShort(path: string): string {
	const home = process.env.HOME;
	return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

export class SessionsView implements Component {
	readonly #options: SessionsViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #notes: Notes;
	readonly #stopWatching: () => void;
	#records: OpenSessionRecord[] = [];
	#limits: ProviderLimits[] = [];
	#projects: ProjectTasks[] = [];
	#rows: OverviewRow[] = [];
	/** The selected row, by its key, so the selection stays on it as the list reorders. */
	#selected: string | undefined;
	#scroll = 0;
	/** The sessions open as the view opened, which are simply there; those that open later come out of the dark. */
	readonly #atFirst: ReadonlySet<number>;
	#input: Asking | undefined;
	#busy = false;

	constructor(options: SessionsViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#notes = new Notes(this.#motion);
		this.#refresh();
		this.#atFirst = new Set(this.#records.map((record) => record.pid));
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

	/** The selected session, if a session is selected. */
	get selected(): OpenSessionRecord | undefined {
		const row = this.#selectedRow();
		return row?.kind === "session" ? row.record : undefined;
	}

	#selectedRow(): OverviewRow | undefined {
		const selected = this.#selected;
		return selected === undefined ? undefined : this.#rows.find((row) => keyOf(row) === selected);
	}

	#refresh(): void {
		this.#records = this.#options.source.sessions();
		this.#limits = this.#options.source.limits();
		this.#projects = this.#options.source.tasks?.() ?? [];
		this.#rows = overviewRows(this.#records, this.#projects);
		if (!this.#selectedRow()) this.#selected = this.#selectable()[0];
		const asking = this.#input;
		if (asking?.kind === "message" && !this.#records.some((record) => record.pid === asking.record.pid)) {
			this.#input = undefined;
			this.#notes.say("The session closed before your message went", true);
		}
	}

	/** The keys of the rows you can select: sessions and tasks. */
	#selectable(): string[] {
		return this.#rows.flatMap((row) => keyOf(row) ?? []);
	}

	#move(step: number): void {
		const keys = this.#selectable();
		if (keys.length === 0) return;
		const index = keys.indexOf(this.#selected ?? "");
		this.#selected = keys[Math.min(keys.length - 1, Math.max(0, (index === -1 ? 0 : index) + step))];
	}

	async #act(does: () => Promise<void>): Promise<void> {
		if (this.#busy) return;
		this.#busy = true;
		try {
			await does();
		} catch (error) {
			this.#notes.say((error as Error).message, true);
		} finally {
			this.#busy = false;
			this.#options.requestRender();
		}
	}

	handleInput(data: string): void {
		this.#motion.touch();
		if (this.#input) {
			this.#handleAsking(data);
			return;
		}
		const row = this.#selectedRow();
		const record = this.selected;
		// A letter as you typed it, also from a terminal that reports every key, as the Kitty keyboard protocol does.
		const typed = decodePrintableKey(data) ?? data;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) {
			this.#options.close();
		} else if (matchesKey(data, "up") || typed === "k") {
			this.#move(-1);
		} else if (matchesKey(data, "down") || typed === "j") {
			this.#move(1);
		} else if (matchesKey(data, "home") || typed === "g") {
			this.#move(-Infinity);
		} else if (matchesKey(data, "end") || typed === "G") {
			this.#move(Infinity);
		} else if (matchesKey(data, "enter") && row?.kind === "task" && this.#options.actions.start) {
			this.#askPath({ kind: "task", task: row.task, project: row.project });
		} else if (matchesKey(data, "enter") && record) {
			void this.#act(async () => {
				const went = await this.#options.actions.go(record);
				if (went.close) this.#options.close();
				else if (went.said) this.#notes.say(went.said);
			});
		} else if (typed === "n" && this.#options.actions.start) {
			const project = this.#projectOf(row);
			this.#input = { kind: "name", ...project, field: this.#field("") };
		} else if (typed === "s" && record) {
			void this.#act(async () => {
				const answer = await this.#options.actions.stop(record);
				this.#notes.say(answer.ok ? answer.said : answer.error, !answer.ok);
			});
		} else if (typed === "m" && record) {
			this.#input = { kind: "message", record, field: this.#field("", "your message") };
		}
		this.#options.requestRender();
	}

	#field(value: string, placeholder = ""): Input {
		const field = fieldOf(this.#options.paint, placeholder);
		field.focused = true;
		if (value) field.setValue(value);
		return field;
	}

	/** The project a row belongs to, which a task created there joins, with its main checkout. */
	#projectOf(row: OverviewRow | undefined): { project?: string; main?: string } {
		if (row?.kind === "task") return { project: row.project.project, main: row.project.main };
		if (row?.kind !== "session" || !row.record.project) return {};
		const known = this.#projects.find((project) => project.project === row.record.project);
		return { project: row.record.project, main: known?.main ?? row.record.workspace };
	}

	#askPath(target: TaskTarget): void {
		const place = this.#options.actions.placeFor?.(target) ?? "";
		this.#input = { kind: "path", target, field: this.#field(homeShort(place), "the folder to start in") };
	}

	#handleAsking(data: string): void {
		const input = this.#input;
		if (!input) return;
		if (matchesKey(data, "escape")) this.#input = undefined;
		else if (matchesKey(data, "enter")) this.#submit(input, input.field.getValue().trim());
		else input.field.handleInput(data);
		this.#options.requestRender();
	}

	#submit(input: Asking, text: string): void {
		if (!text) return;
		this.#input = undefined;
		switch (input.kind) {
			case "message":
				this.#send(input.record, text);
				return;
			case "name": {
				const name = asTaskName(text);
				if (name)
					this.#input = { kind: "goal", name, project: input.project, main: input.main, field: this.#field("") };
				return;
			}
			case "goal":
				this.#askPath({ kind: "new", name: input.name, goal: text, project: input.project, main: input.main });
				return;
			case "path": {
				const start = this.#options.actions.start;
				if (!start) return;
				void this.#act(async () => {
					const started = await start(input.target, text);
					if (started.close) this.#options.close();
					else if (started.said) this.#notes.say(started.said);
				});
				return;
			}
		}
	}

	#send(record: OpenSessionRecord, text: string): void {
		if (!text.trim()) return;
		void this.#act(async () => {
			const answer = await this.#options.actions.message(record, text);
			this.#notes.say(answer.ok ? `${answer.said}: ${truncateToWidth(text, 60, "…")}` : answer.error, !answer.ok);
		});
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { tones, mode } = paint;
		const now = this.#now();
		const waiting = waitingCount(this.#records);
		const counts: Line = [
			run(`${this.#records.length} open`, tones.muted),
			...(waiting ? [run(" · ", tones.faint), run(`${waiting} waiting`, tones.asks)] : []),
		];
		const meters = this.#meters(paint, now);
		const beside = meters.join("   ");
		const isBeside = "Sessions".length + visibleWidth(beside) + 10 <= width;
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "Sessions",
				right: isBeside ? beside : "",
				keys: this.#keys(),
				said: this.#notes.text(paint) || toText(counts, mode),
				most: this.#options.height(),
			},
			(inner, room) => {
				const above = isBeside || meters.length === 0 ? [""] : ["", ...meters, ""];
				const asks = this.#asking(paint, inner);
				const body = this.#body(paint, inner, now, Math.max(1, room - above.length - asks.length - 1));
				const lines: SheetLine[] = [...above, ...body, ...asks, ""];
				if (this.#options.fills)
					lines.splice(above.length + body.length, 0, ...Array<string>(Math.max(0, room - lines.length)).fill(""));
				return lines;
			},
		);
	}

	/** A meter for each limit window that counts all of a subscription's use. */
	#meters(paint: Paint, now: number): string[] {
		const shown = this.#limits.flatMap((limits) => {
			const windows = limits.windows.filter((window) => window.kind !== "other");
			return windows.length > 0 ? [{ provider: limits.provider, windows }] : [];
		});
		return shown.flatMap(({ provider, windows }) => {
			const lines = meterLines(paint, this.#motion, windows, now, { barWidth: 10, resets: true, scope: provider });
			return shown.length > 1 ? lines.map((line) => `${paint.fg(paint.tones.muted, provider)} ${line}`) : lines;
		});
	}

	#keys(): KeyHint[] {
		if (this.#input) {
			const { kind } = this.#input;
			return [
				["↵", kind === "message" ? "send" : kind === "path" ? "start" : "next"],
				["esc", "cancel"],
			];
		}
		const row = this.#selectedRow();
		return [
			...(row?.kind === "task" ? ([["↵", "start an agent"]] as const) : []),
			...(row?.kind === "session"
				? ([
						["↵", "go"],
						["s", "stop"],
						["m", "message"],
					] as const)
				: []),
			...(this.#options.actions.start ? ([["n", "new task"]] as const) : []),
			["q", "quit"],
		];
	}

	#body(paint: Paint, width: number, now: number, room: number): SheetLine[] {
		const { tones, mode } = paint;
		if (this.#rows.length === 0)
			return [
				paint.fg(tones.soft, "No open sessions."),
				paint.fg(tones.faint, "Start one with castro in any terminal, or in herdr."),
			];
		const lines: { line: Line; key?: string }[] = [];
		for (const row of this.#rows) {
			if (row.kind === "session")
				lines.push({ line: this.#sessionLine(paint, row.record, width, now), key: keyOf(row) });
			else if (row.kind === "task") lines.push({ line: this.#taskLine(paint, row.task, width, now), key: keyOf(row) });
			else {
				if (lines.length > 0) lines.push({ line: [] });
				const path = row.kind === "workspace" ? row.workspace : row.path;
				const says = [run(row.label, tones.text, { bold: true })];
				if (path) says.push(run(`  ${homeShort(path)}`, tones.faint));
				lines.push({ line: cut(says, width) });
			}
		}
		const selected = lines.findIndex((line) => line.key !== undefined && line.key === this.#selected);
		const shown = scrolled(lines, selected, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows.map(({ line, key }) => {
			const go = () => {
				this.#selected = key;
			};
			return { text: toText(line, mode), go: key === undefined ? undefined : go };
		});
	}

	#stateColor(paint: Paint, { state, detail }: OpenSessionRecord): Color {
		const { asks, failed, done, works, line, faint } = paint.tones;
		if (state === "waiting") return asks;
		if (state === "failed") return failed;
		if (state === "idle") return detail === "stopped" ? faint : done;
		return mixed(line, works, 0.3 + 0.7 * this.#motion.breath(1400));
	}

	/** A row of what it is and what it does, the first cut so there is room for the second, with facts at its right. */
	#row(paint: Paint, key: string, lead: Line, what: string, about: string, facts: Line, width: number): Line {
		const { accent, text, soft, faint } = paint.tones;
		const isHere = key === this.#selected;
		const roomBeside = (shown: Line) => width - 2 - widthOf(lead) - widthOf(shown) - 2;
		// In a narrow pane what it is comes before all that is known of it, but for how long ago that was.
		const shown = roomBeside(facts) < ROOM_FOR_ONE ? facts.slice(-1) : facts;
		const room = Math.max(10, roomBeside(shown));
		// Both get what they need where there is room, or half of it each; with little, what it is goes alone.
		const both = about && room >= ROOM_FOR_BOTH;
		const named = truncateToWidth(
			what,
			both ? Math.max(Math.floor(room / 2), room - 2 - visibleWidth(about)) : room,
			"…",
		);
		const line: Line = [isHere ? mark("❯ ", accent) : mark("  "), ...lead];
		line.push(run(named, isHere ? text : soft, { bold: isHere }));
		if (both) line.push(run(`  ${about}`, faint));
		return spread(line, shown, width);
	}

	#sessionLine(paint: Paint, record: OpenSessionRecord, width: number, now: number): Line {
		const { text, muted, faint, works, ground } = paint.tones;
		const name = `s${record.pid}`;
		const appears = this.#motion.settled(`open:${name}`, true, APPEAR_MS, !this.#atFirst.has(record.pid));
		const flash = 1 - this.#motion.settled(`state:${name}`, record.state, FLASH_MS);
		const state = mixed(this.#stateColor(paint, record), text, flash * 0.8);
		const model = record.model ? record.model.id.replace(/^claude-/, "") : "";
		const percent = record.context?.percent ?? undefined;
		this.#motion.wake(now - record.since < 60_000 ? 1000 : 60_000);
		const facts: Line = [
			run(record.background ? `${record.background} in background  ` : "", works),
			run(model, muted),
			run(percent === undefined ? "" : ` ${Math.round(percent)}%`, faint),
			run(`  ${ago(record.since, now).padStart(3)}`, faint),
		];
		const lead: Line = [mark("● ", state), run(record.state.padEnd(9), state, { bold: flash > 0.5 })];
		const title = `${titleOf(record)}${this.#options.here === record.pid ? " (this one)" : ""}`;
		const line = this.#row(paint, name, lead, title, record.detail ?? "", facts, width);
		return appears === 1 ? line : line.map((one) => (one.fg ? { ...one, fg: mixed(ground, one.fg, appears) } : one));
	}

	/** A task no open session works on: with its progress, goal and branches. */
	#taskLine(paint: Paint, task: Task, width: number, now: number): Line {
		const { muted, faint } = paint.tones;
		const [branch] = task.branches;
		const facts: Line = [run(branch ? `${branch}  ` : "", faint), run(ago(task.worked, now).padStart(3), faint)];
		const lead: Line = [mark("○ ", faint), run("task".padEnd(9), muted)];
		return this.#row(paint, `t${task.project}|${task.id}`, lead, taskLabel(task), goal(task), facts, width);
	}

	/** What it asks for, below the list, while it asks. */
	#asking(paint: Paint, width: number): string[] {
		const input = this.#input;
		if (!input) return [];
		const { text, muted, asks } = paint.tones;
		const strong = (what: string) => paint.fg(text, truncateToWidth(what, 40, "…"));
		const label = (what: string) => paint.fg(muted, what);
		const says =
			input.kind === "message"
				? `${label("Message to")} ${strong(titleOf(input.record))}`
				: input.kind === "name"
					? label("New task's name")
					: input.kind === "goal"
						? `${strong(input.name)}${label("'s goal, in one line")}`
						: `${label("Start")} ${strong(input.target.kind === "task" ? input.target.task.name : input.target.name)} ${label("in")}`;
		const prompt = `${paint.fg(asks, "❯")} ${says}  `;
		return ["", prompt + (input.field.render(Math.max(10, width - visibleWidth(prompt)))[0] ?? "")];
	}
}

// The orchestrator's screen (CONTEXT.md, "Orchestrator"): every open session by workspace, those waiting for you first,
// each with its state, title, what it does and its model, under the limit windows; Enter goes to a session, s stops
// it, m sends it a message. Below each project's sessions, dimmed, its open tasks no open session works on: Enter starts
// an agent on one, and n creates a task, both asking for the path the agent starts in. It is one pi-tui component,
// which castro sessions shows full screen, in a herdr popup or any terminal, and the agent's /sessions shows over its
// transcript.
//
// Its transitions: a session's state flashes as it changes and a new one fades in, the selection's mark and title
// brighten as it moves, a working session's spinner turns and a waiting one's mark breathes, and the limit windows'
// bars glide to their numbers. Frames run only while one of them moves.

import type { Color } from "@earendil-works/pi-tui";
import {
	type Component,
	decodePrintableKey,
	Input,
	matchesKey,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { asTaskName, goal, type Task, taskLabel } from "../tasks/tasks.ts";
import { ago } from "../tui/meters.ts";
import { Frames, fadeAt, pulse, spinnerFrame } from "../tui/motion.ts";
import type { Paint } from "../tui/palette.ts";
import { LimitMeters } from "../tui/usage-meters.ts";
import type { ProviderLimits } from "../usage/limit-windows.ts";
import type { SessionAnswer } from "./commands.ts";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";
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
	/** How many rows the view has. */
	height: () => number;
	/** The pid of the agent showing the view over its transcript, whose session is marked as this one. */
	here?: number;
	/** Whether to draw a frame around it, as over the agent's transcript. */
	framed?: boolean;
	now?: () => number;
}

const FLASH_MS = 1400;
const APPEAR_MS = 500;
const SELECT_MS = 180;
const NOTE_MS = 4000;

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
	readonly #now: () => number;
	readonly #frames: Frames;
	readonly #meters: LimitMeters;
	readonly #stopWatching: () => void;
	#records: OpenSessionRecord[] = [];
	#limits: ProviderLimits[] = [];
	#projects: ProjectTasks[] = [];
	#rows: OverviewRow[] = [];
	/** The selected row, by its key, so the selection stays on it as the list reorders. */
	#selected: string | undefined;
	#selectedAt = 0;
	#scroll = 0;
	readonly #seen = new Map<number, { state: SessionState; appeared: number; changed: number }>();
	#note: { text: string; at: number; error: boolean } | undefined;
	#input: Asking | undefined;
	#busy = false;
	#first = true;

	constructor(options: SessionsViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#frames = new Frames(options.requestRender, this.#now);
		this.#meters = new LimitMeters(this.#frames);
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
		const now = this.#now();
		this.#records = this.#options.source.sessions();
		this.#limits = this.#options.source.limits();
		this.#projects = this.#options.source.tasks?.() ?? [];
		this.#rows = overviewRows(this.#records, this.#projects);
		const live = new Set(this.#records.map((record) => record.pid));
		for (const pid of this.#seen.keys()) if (!live.has(pid)) this.#seen.delete(pid);
		for (const record of this.#records) {
			const seen = this.#seen.get(record.pid);
			if (!seen) {
				// Those open as the view opens are simply there; those that open later fade in.
				this.#seen.set(record.pid, { state: record.state, appeared: this.#first ? 0 : now, changed: 0 });
				if (!this.#first) this.#frames.until(now + APPEAR_MS);
			} else if (seen.state !== record.state) {
				seen.state = record.state;
				seen.changed = now;
				this.#frames.until(now + FLASH_MS);
			}
		}
		if (!this.#selectedRow()) this.#select(this.#selectable()[0], now);
		if (this.#input?.kind === "message" && !live.has(this.#input.record.pid)) {
			this.#input = undefined;
			this.#say("The session closed before your message went", true);
		}
		this.#first = false;
		this.#frames.hold(
			"spinner",
			this.#records.some((record) => record.state === "working"),
		);
		this.#frames.hold(
			"waiting",
			this.#records.some((record) => record.state === "waiting"),
		);
	}

	/** The keys of the rows you can select: sessions and tasks. */
	#selectable(): string[] {
		return this.#rows.flatMap((row) => keyOf(row) ?? []);
	}

	#select(key: string | undefined, now: number): void {
		if (key === this.#selected) return;
		this.#selected = key;
		this.#selectedAt = now;
		this.#frames.until(now + SELECT_MS);
	}

	#move(step: number): void {
		const keys = this.#selectable();
		if (keys.length === 0) return;
		const index = keys.indexOf(this.#selected ?? "");
		const next = Math.min(keys.length - 1, Math.max(0, (index === -1 ? 0 : index) + step));
		this.#select(keys[next], this.#now());
	}

	#say(text: string, error = false): void {
		const now = this.#now();
		this.#note = { text, at: now, error };
		this.#frames.until(now + NOTE_MS);
	}

	async #act(run: () => Promise<void>): Promise<void> {
		if (this.#busy) return;
		this.#busy = true;
		try {
			await run();
		} catch (error) {
			this.#say((error as Error).message, true);
		} finally {
			this.#busy = false;
			this.#options.requestRender();
		}
	}

	handleInput(data: string): void {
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
				else if (went.said) this.#say(went.said);
			});
		} else if (typed === "n" && this.#options.actions.start) {
			const project = this.#projectOf(row);
			this.#input = { kind: "name", ...project, field: this.#field("") };
		} else if (typed === "s" && record) {
			void this.#act(async () => {
				const answer = await this.#options.actions.stop(record);
				this.#say(answer.ok ? answer.said : answer.error, !answer.ok);
			});
		} else if (typed === "m" && record) {
			this.#input = { kind: "message", record, field: this.#field("", "your message") };
		}
		this.#options.requestRender();
	}

	#field(value: string, placeholder = ""): Input {
		const field = new Input({ prompt: "", placeholder });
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
					else if (started.said) this.#say(started.said);
				});
				return;
			}
		}
	}

	#send(record: OpenSessionRecord, text: string): void {
		if (!text.trim()) return;
		void this.#act(async () => {
			const answer = await this.#options.actions.message(record, text);
			this.#say(answer.ok ? `${answer.said}: ${truncateToWidth(text, 60, "…")}` : answer.error, !answer.ok);
		});
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		if (!this.#options.framed) return this.#content(paint, width, this.#options.height());
		const { highlightHigh } = paint.colors;
		const inner = Math.max(10, width - 2);
		const side = paint.fg(highlightHigh, "│");
		const lines = this.#content(paint, inner, this.#options.height() - 2).map((line) => {
			const pad = Math.max(0, inner - visibleWidth(line));
			return `${side}${line}${" ".repeat(pad)}${side}`;
		});
		return [
			paint.fg(highlightHigh, `╭${"─".repeat(inner)}╮`),
			...lines,
			paint.fg(highlightHigh, `╰${"─".repeat(inner)}╯`),
		];
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		const now = this.#now();
		const height = Math.max(4, rows);
		const header = this.#header(paint, width, now);
		const footer = this.#footer(paint, width, now);
		const room = Math.max(1, height - header.length - footer.length);
		const body = this.#body(paint, width, now, room);
		const lines = [...header, ...body];
		while (lines.length < height - footer.length) lines.push("");
		return [...lines, ...footer].map((line) => truncateToWidth(line, width, ""));
	}

	#header(paint: Paint, width: number, now: number): string[] {
		const { iris, subtle, muted, highlightMed } = paint.colors;
		const title = ` ${paint.style("◆", { fg: iris })} ${paint.style("castro", { fg: iris, bold: true })} ${paint.fg(subtle, "sessions")}`;
		const shown = this.#limits.flatMap((limits) => {
			const windows = limits.windows.filter((window) => window.kind !== "other");
			return windows.length > 0 ? [{ provider: limits.provider, windows }] : [];
		});
		const named = (provider: string) => (shown.length > 1 ? `${paint.fg(muted, provider)} ` : "");
		const right = shown
			.map(
				({ provider, windows }) =>
					named(provider) +
					this.#meters.render(paint, windows, now, { barWidth: 10, resets: true, scope: provider }).join("   "),
			)
			.join("    ");
		const fits = visibleWidth(title) + 4 + visibleWidth(right) <= width;
		const lines = [fits ? title + " ".repeat(width - visibleWidth(title) - visibleWidth(right) - 1) + right : title];
		if (!fits) {
			// Too narrow for both on one line: each window gets a line of its own.
			for (const { provider, windows } of shown) {
				for (const meter of this.#meters.render(paint, windows, now, { barWidth: 8, resets: true, scope: provider })) {
					lines.push(`   ${named(provider)}${meter}`);
				}
			}
		}
		lines.push(paint.fg(highlightMed, "─".repeat(width)));
		return lines;
	}

	#body(paint: Paint, width: number, now: number, room: number): string[] {
		const { muted, subtle, iris } = paint.colors;
		if (this.#rows.length === 0) {
			return [
				"",
				`   ${paint.fg(subtle, "No open sessions.")}`,
				`   ${paint.fg(muted, "Start one with castro in any terminal, or in herdr.")}`,
			];
		}
		const lines: { text: string; key?: string }[] = [];
		for (const row of this.#rows) {
			if (row.kind === "workspace" || row.kind === "project") {
				if (lines.length > 0) lines.push({ text: "" });
				const path = row.kind === "workspace" ? row.workspace : row.path;
				lines.push({
					text: ` ${paint.style(row.label, { fg: iris, bold: true })}${path ? `  ${paint.fg(muted, homeShort(path))}` : ""}`,
				});
			} else if (row.kind === "task") {
				lines.push({ text: this.#taskLine(paint, row.task, width, now), key: keyOf(row) });
			} else {
				lines.push({ text: this.#sessionLine(paint, row.record, width, now), key: keyOf(row) });
			}
		}
		// Keeps the selected row in view, with its workspace's name when it is the first of it.
		const selected = lines.findIndex((line) => line.key !== undefined && line.key === this.#selected);
		if (selected !== -1) {
			if (selected - 1 < this.#scroll) this.#scroll = Math.max(0, selected - 1);
			if (selected >= this.#scroll + room) this.#scroll = selected - room + 1;
		}
		this.#scroll = Math.max(0, Math.min(this.#scroll, Math.max(0, lines.length - room)));
		return lines.slice(this.#scroll, this.#scroll + room).map((line) => line.text);
	}

	#stateLook(paint: Paint, record: OpenSessionRecord, now: number): { glyph: string; color: Color } {
		const { gold, love, foam, iris, subtle } = paint.colors;
		switch (record.state) {
			case "working":
				return { glyph: spinnerFrame(now), color: iris };
			case "waiting":
				return { glyph: "◆", color: paint.mix(gold, subtle, pulse(now) * 0.55) };
			case "failed":
				return { glyph: "✗", color: love };
			case "idle":
				return { glyph: "●", color: record.detail === "stopped" ? subtle : foam };
		}
	}

	#sessionLine(paint: Paint, record: OpenSessionRecord, width: number, now: number): string {
		const { iris, text, subtle, muted, highlightHigh, foam } = paint.colors;
		const seen = this.#seen.get(record.pid);
		const selected = `s${record.pid}` === this.#selected;
		const selection = selected ? fadeAt(this.#selectedAt, SELECT_MS, now) : 0;
		const appear = seen?.appeared ? fadeAt(seen.appeared, APPEAR_MS, now) : 1;
		const flash = seen?.changed ? 1 - fadeAt(seen.changed, FLASH_MS, now) : 0;
		const fade = (color: Color) => paint.mix(highlightHigh, color, appear);

		const mark = selected ? paint.fg(fade(paint.mix(highlightHigh, iris, selection)), "▌") : " ";
		const look = this.#stateLook(paint, record, now);
		const stateColor = fade(paint.mix(look.color, text, flash * 0.8));
		const state = paint.style(`${look.glyph} ${record.state.padEnd(7)}`, { fg: stateColor, bold: flash > 0.5 });
		const titleColor = fade(selected ? paint.mix(subtle, text, selection) : subtle);
		const here = this.#options.here === record.pid ? paint.fg(muted, " (this one)") : "";
		const model = record.model ? record.model.id.replace(/^claude-/, "") : "";
		const context =
			record.context?.percent === null || record.context?.percent === undefined
				? ""
				: ` ${Math.round(record.context.percent)}%`;
		const background = record.background ? `${paint.fg(fade(foam), `▸${record.background}`)}  ` : "";
		const right = `${background}${paint.fg(fade(subtle), model)}${paint.fg(fade(muted), context)}  ${paint.fg(fade(muted), ago(record.since, now).padStart(3))}`;
		const rightWidth = visibleWidth(right);
		const lead = `  ${mark} ${state} `;
		const available = Math.max(10, width - visibleWidth(lead) - rightWidth - 2);
		const titleWidth = Math.min(Math.max(16, Math.floor(available * 0.45)), available);
		const title = truncateToWidth(titleOf(record), titleWidth, "…");
		const titleText = paint.style(title, { fg: titleColor, bold: selected }) + here;
		const detailRoom = available - visibleWidth(titleText) - 2;
		const detail =
			detailRoom > 6 && record.detail
				? `  ${paint.fg(fade(muted), truncateToWidth(record.detail, detailRoom, "…"))}`
				: "";
		const left = `${lead}${titleText}${detail}`;
		const pad = Math.max(1, width - visibleWidth(left) - rightWidth - 1);
		return `${left}${" ".repeat(pad)}${right}`;
	}

	/** A task no open session works on: dimmed, with its progress, goal and branches. */
	#taskLine(paint: Paint, task: Task, width: number, now: number): string {
		const { iris, muted, subtle, highlightHigh, pine } = paint.colors;
		const selected = `t${task.project}|${task.id}` === this.#selected;
		const selection = selected ? fadeAt(this.#selectedAt, SELECT_MS, now) : 0;
		const mark = selected ? paint.fg(paint.mix(highlightHigh, iris, selection), "▌") : " ";
		const lead = `  ${mark} ${paint.fg(muted, "○ task   ")} `;
		const right = `${task.branches.length > 0 ? `${paint.fg(paint.mix(muted, pine, 0.5), task.branches[0] ?? "")}  ` : ""}${paint.fg(muted, ago(task.worked, now).padStart(3))}`;
		const available = Math.max(10, width - visibleWidth(lead) - visibleWidth(right) - 2);
		const label = truncateToWidth(
			taskLabel(task),
			Math.min(Math.max(16, Math.floor(available * 0.45)), available),
			"…",
		);
		const labelText = paint.style(label, {
			fg: selected ? paint.mix(muted, subtle, 0.5 + selection / 2) : muted,
			bold: selected,
		});
		const goalRoom = available - visibleWidth(labelText) - 2;
		const about = goal(task);
		const goalText = goalRoom > 6 && about ? `  ${paint.fg(muted, truncateToWidth(about, goalRoom, "…"))}` : "";
		const left = `${lead}${labelText}${goalText}`;
		return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}

	/** What the line along the foot asks for, while it asks. */
	#asking(paint: Paint): string {
		const { text, subtle } = paint.colors;
		const input = this.#input;
		switch (input?.kind) {
			case "message":
				return `${paint.fg(subtle, "message to")} ${paint.fg(text, truncateToWidth(titleOf(input.record), 40, "…"))}`;
			case "name":
				return paint.fg(subtle, "new task's name");
			case "goal":
				return paint.fg(subtle, `${input.name}'s goal, in one line`);
			case "path":
				return `${paint.fg(subtle, "start")} ${paint.fg(text, input.target.kind === "task" ? input.target.task.name : input.target.name)} ${paint.fg(subtle, "in")}`;
			default:
				return "";
		}
	}

	#footer(paint: Paint, width: number, now: number): string[] {
		const { text, muted, subtle, highlightMed, love, gold, foam } = paint.colors;
		const lines = [paint.fg(highlightMed, "─".repeat(width))];
		if (this.#input) {
			const prompt = ` ${this.#asking(paint)} ${paint.fg(foam, "›")} `;
			const field = this.#input.field.render(Math.max(10, width - visibleWidth(prompt)))[0] ?? "";
			lines.push(prompt + field);
			const done = this.#input.kind === "message" ? "send" : this.#input.kind === "path" ? "start" : "next";
			lines.push(
				` ${paint.fg(text, "enter")} ${paint.fg(muted, done)}  ${paint.fg(text, "esc")} ${paint.fg(muted, "cancel")}`,
			);
			return lines;
		}
		const note = this.#note;
		const shown = note && now - note.at < NOTE_MS ? note : undefined;
		if (shown) {
			const left = 1 - fadeAt(shown.at + NOTE_MS - 1200, 1200, now);
			const color = paint.mix(highlightMed, shown.error ? love : gold, left);
			lines.push(` ${paint.fg(color, shown.text)}`);
		} else {
			lines.push("");
		}
		const onTask = this.#selectedRow()?.kind === "task";
		const keys = [
			...(onTask
				? [["enter", "start an agent"]]
				: [
						["enter", "go"],
						["s", "stop"],
						["m", "message"],
					]),
			...(this.#options.actions.start ? [["n", "new task"]] : []),
			["q", "quit"],
		]
			.map(([key, what]) => `${paint.fg(text, key as string)} ${paint.fg(muted, what as string)}`)
			.join(paint.fg(muted, " · "));
		const waiting = waitingCount(this.#records);
		const counts = `${paint.fg(subtle, `${this.#records.length} open`)}${waiting ? paint.fg(muted, " · ") + paint.fg(gold, `${waiting} waiting`) : ""}`;
		const left = ` ${keys}`;
		const pad = Math.max(1, width - visibleWidth(left) - visibleWidth(counts) - 1);
		lines.push(`${left}${" ".repeat(pad)}${counts}`);
		return lines;
	}
}

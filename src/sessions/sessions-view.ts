// The orchestrator's screen (CONTEXT.md, "Orchestrator"): every open session by workspace, those waiting for you first,
// each with its state, title, what it does and its model, under the limit windows; Enter goes to a session, s stops
// it, m sends it a message. It is one pi-tui component, which castro sessions shows full screen, in a herdr popup or any
// terminal, and the agent's /sessions shows over its transcript.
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
import { ago } from "../tui/meters.ts";
import { Frames, fadeAt, pulse, spinnerFrame } from "../tui/motion.ts";
import type { Paint } from "../tui/palette.ts";
import { LimitMeters } from "../tui/usage-meters.ts";
import type { ProviderLimits } from "../usage/limit-windows.ts";
import type { SessionAnswer } from "./commands.ts";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";
import { groupByWorkspace, titleOf, waitingCount } from "./overview.ts";

export interface SessionsSource {
	sessions(): OpenSessionRecord[];
	/** The limit windows of every provider with any. */
	limits(): ProviderLimits[];
	/** Calls back when either may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
}

export interface SessionActions {
	/** Goes to a session; says whether the view is done, and what to tell you if it stays. */
	go(record: OpenSessionRecord): Promise<{ close: boolean; said?: string }>;
	stop(record: OpenSessionRecord): Promise<SessionAnswer>;
	message(record: OpenSessionRecord, text: string): Promise<SessionAnswer>;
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

type Row = { kind: "group"; label: string; workspace: string } | { kind: "session"; record: OpenSessionRecord };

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
	#rows: Row[] = [];
	/** The selected session, by pid, so the selection stays on it as the list reorders. */
	#selected: number | undefined;
	#selectedAt = 0;
	#scroll = 0;
	readonly #seen = new Map<number, { state: SessionState; appeared: number; changed: number }>();
	#note: { text: string; at: number; error: boolean } | undefined;
	#input: { record: OpenSessionRecord; field: Input } | undefined;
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

	get selected(): OpenSessionRecord | undefined {
		return this.#records.find((record) => record.pid === this.#selected);
	}

	#refresh(): void {
		const now = this.#now();
		this.#records = this.#options.source.sessions();
		this.#limits = this.#options.source.limits();
		const groups = groupByWorkspace(this.#records);
		this.#rows = groups.flatMap((group): Row[] => [
			{ kind: "group", label: group.label, workspace: group.workspace },
			...group.sessions.map((record): Row => ({ kind: "session", record })),
		]);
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
		if (this.#selected === undefined || !live.has(this.#selected)) {
			this.#select(this.#sessionRows()[0]?.pid, now);
		}
		if (this.#input && !live.has(this.#input.record.pid)) {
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

	#sessionRows(): OpenSessionRecord[] {
		return this.#rows.flatMap((row) => (row.kind === "session" ? [row.record] : []));
	}

	#select(pid: number | undefined, now: number): void {
		if (pid === this.#selected) return;
		this.#selected = pid;
		this.#selectedAt = now;
		this.#frames.until(now + SELECT_MS);
	}

	#move(step: number): void {
		const sessions = this.#sessionRows();
		if (sessions.length === 0) return;
		const index = sessions.findIndex((record) => record.pid === this.#selected);
		const next = Math.min(sessions.length - 1, Math.max(0, (index === -1 ? 0 : index) + step));
		this.#select(sessions[next]?.pid, this.#now());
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
			this.#handleMessageInput(data);
			return;
		}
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
		} else if (matchesKey(data, "enter") && record) {
			void this.#act(async () => {
				const went = await this.#options.actions.go(record);
				if (went.close) this.#options.close();
				else if (went.said) this.#say(went.said);
			});
		} else if (typed === "s" && record) {
			void this.#act(async () => {
				const answer = await this.#options.actions.stop(record);
				this.#say(answer.ok ? answer.said : answer.error, !answer.ok);
			});
		} else if (typed === "m" && record) {
			const field = new Input({ prompt: "", placeholder: "your message" });
			field.focused = true;
			field.onSubmit = (text) => this.#send(record, text);
			field.onEscape = () => {
				this.#input = undefined;
			};
			this.#input = { record, field };
		}
		this.#options.requestRender();
	}

	#handleMessageInput(data: string): void {
		const input = this.#input;
		if (!input) return;
		if (matchesKey(data, "escape")) input.field.onEscape?.();
		else input.field.handleInput(data);
		this.#options.requestRender();
	}

	#send(record: OpenSessionRecord, text: string): void {
		if (!text.trim()) return;
		this.#input = undefined;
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
		const lines: { text: string; pid?: number }[] = [];
		for (const row of this.#rows) {
			if (row.kind === "group") {
				if (lines.length > 0) lines.push({ text: "" });
				lines.push({
					text: ` ${paint.style(row.label, { fg: iris, bold: true })}  ${paint.fg(muted, homeShort(row.workspace))}`,
				});
			} else {
				lines.push({ text: this.#sessionLine(paint, row.record, width, now), pid: row.record.pid });
			}
		}
		// Keeps the selected session in view, with its workspace's name when it is the first of it.
		const selected = lines.findIndex((line) => line.pid !== undefined && line.pid === this.#selected);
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
		const selected = record.pid === this.#selected;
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

	#footer(paint: Paint, width: number, now: number): string[] {
		const { text, muted, subtle, highlightMed, love, gold, foam } = paint.colors;
		const lines = [paint.fg(highlightMed, "─".repeat(width))];
		if (this.#input) {
			const to = truncateToWidth(titleOf(this.#input.record), 40, "…");
			const prompt = ` ${paint.fg(subtle, "message to")} ${paint.fg(text, to)} ${paint.fg(foam, "›")} `;
			const field = this.#input.field.render(Math.max(10, width - visibleWidth(prompt)))[0] ?? "";
			lines.push(prompt + field);
			lines.push(
				` ${paint.fg(text, "enter")} ${paint.fg(muted, "send")}  ${paint.fg(text, "esc")} ${paint.fg(muted, "cancel")}`,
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
		const keys = [
			["enter", "go"],
			["s", "stop"],
			["m", "message"],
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

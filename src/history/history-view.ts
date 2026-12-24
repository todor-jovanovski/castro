// /history in the agent (the spec's "Session history"): searches the project's sessions, or with tab every project's,
// as you type, and lists the matches, the latest first, under their session's when, task and line, with the messages
// around the selected match in a pane below. Enter resumes the match's session, as /resume does.
import {
	type Color,
	type Component,
	type Input,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { ActionDone } from "../tasks/task-view.ts";
import { Sheet, type SheetLine } from "../tui/hollow.ts";
import { type Line, run } from "../tui/ink.ts";
import { Motion } from "../tui/motion.ts";
import { fieldOf, listRow, Notes, scrolled, twoEnds } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/tones.ts";
import { ago } from "./briefing.ts";
import type { HistoryMessage, MessageKind } from "./messages.ts";
import { termRanges } from "./query.ts";
import type { HistoryResults, MatchHit, SessionHit } from "./search.ts";
import { sessionLine } from "./session-facts.ts";
import type { SessionMatches } from "./session-index.ts";

export interface HistorySource {
	/** Brings the index up to date with the session files, which a search waits for. */
	ready(): Promise<void>;
	/** The matches of what you typed, with snippets about so wide. */
	search(words: string, all: boolean, width: number): HistoryResults | undefined;
	/** Every message of a session file. */
	messages(file: string): Promise<HistoryMessage[]>;
	taskName(project: string, id: string): string | undefined;
	projectName(project: string): string;
}

export interface HistoryViewOptions {
	source: HistorySource;
	resume(session: SessionMatches): Promise<ActionDone>;
	/** The project's name, for the header. */
	project: string;
	/** What /history was given to search for, and whether in every project. */
	words: string;
	all: boolean;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	now?: () => number;
}

type Row = { kind: "session"; hit: SessionHit } | { kind: "match"; hit: SessionHit; match: MatchHit; key: string };

/** How long typing pauses before the search runs. */
const SEARCH_DELAY_MS = 120;
/** The share of the overlay the pane of the selected match takes. */
const PREVIEW_SHARE = 0.45;
/** How many sessions keep their messages read, for going back and forth between matches. */
const KEPT_SESSIONS = 6;
/** At most how many lines one message takes in the pane, and the selected match's. */
const MESSAGE_LINES = 4;
const MATCH_LINES = 10;

const LABELS: Record<MessageKind, string> = {
	you: "you",
	agent: "agent",
	call: "call",
	output: "output",
	shell: "shell",
	handoff: "handoff",
	background: "bg",
	run: "run",
	debug: "debug",
};
const LABEL_WIDTH = 8;

function keyOf(hit: SessionHit, match: MatchHit): string {
	return `${hit.session.file}:${match.offset}`;
}

export class HistoryView implements Component {
	readonly #options: HistoryViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #notes: Notes;
	readonly #input: Input;
	readonly #messages = new Map<string, HistoryMessage[] | "loading" | "failed">();
	#all: boolean;
	#ready = false;
	#results: HistoryResults | undefined;
	#rows: Row[] = [];
	#selected: string | undefined;
	#scroll = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#width = 100;
	/** The width the last search's snippets were cut for. */
	#searchedWidth = 0;
	#listRoom = 10;
	#busy = false;
	#disposed = false;

	constructor(options: HistoryViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#input = fieldOf(options.paint, "words to look for");
		this.#motion = new Motion(options.requestRender);
		this.#notes = new Notes(this.#motion);
		this.#all = options.all;
		this.#input.focused = true;
		if (options.words) this.#input.setValue(options.words);
		options.source.ready().then(
			() => {
				if (this.#disposed) return;
				this.#ready = true;
				this.#search();
				options.requestRender();
			},
			(error: Error) => {
				this.#notes.say(`The sessions could not be indexed: ${error.message}`, true);
				options.requestRender();
			},
		);
	}

	dispose(): void {
		this.#disposed = true;
		clearTimeout(this.#timer);
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	get words(): string {
		return this.#input.getValue();
	}

	get all(): boolean {
		return this.#all;
	}

	get selected(): { hit: SessionHit; match: MatchHit } | undefined {
		const row = this.#rows.find((each) => each.kind === "match" && each.key === this.#selected);
		return row?.kind === "match" ? { hit: row.hit, match: row.match } : undefined;
	}

	#search(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		if (!this.#ready) return;
		this.#searchedWidth = this.#width;
		try {
			this.#results = this.#options.source.search(this.words, this.#all, this.#snippetWidth());
		} catch (error) {
			this.#results = undefined;
			this.#notes.say(`The search failed: ${(error as Error).message}`, true);
		}
		this.#rows = (this.#results?.hits ?? []).flatMap((hit): Row[] => [
			{ kind: "session", hit },
			...hit.matches.map((match) => ({ kind: "match" as const, hit, match, key: keyOf(hit, match) })),
		]);
		const keys = this.#matchKeys();
		if (!this.#selected || !keys.includes(this.#selected)) {
			this.#selected = keys[0];
			this.#scroll = 0;
		}
	}

	#snippetWidth(): number {
		return Math.max(40, this.#width - LABEL_WIDTH - 3);
	}

	#later(): void {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#search();
			this.#options.requestRender();
		}, SEARCH_DELAY_MS);
	}

	#matchKeys(): string[] {
		return this.#rows.flatMap((row) => (row.kind === "match" ? [row.key] : []));
	}

	#move(step: number): void {
		const keys = this.#matchKeys();
		if (keys.length === 0) return;
		const at = Math.max(0, keys.indexOf(this.#selected ?? ""));
		this.#selected = keys[Math.min(keys.length - 1, Math.max(0, at + step))];
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.#options.close();
			return;
		}
		if (matchesKey(data, "up")) this.#move(-1);
		else if (matchesKey(data, "down")) this.#move(1);
		else if (matchesKey(data, "pageUp")) this.#move(-Math.max(1, this.#listRoom - 1));
		else if (matchesKey(data, "pageDown")) this.#move(Math.max(1, this.#listRoom - 1));
		else if (matchesKey(data, "tab")) {
			this.#all = !this.#all;
			this.#search();
		} else if (matchesKey(data, "enter")) this.#resume();
		else {
			const before = this.words;
			this.#input.handleInput(data);
			if (this.words !== before) this.#later();
		}
		this.#options.requestRender();
	}

	#resume(): void {
		const selected = this.selected;
		if (!selected || this.#busy) return;
		this.#busy = true;
		void this.#options
			.resume(selected.hit.session)
			.then(
				(done) => {
					if (done.close) this.#options.close();
					else if (done.said) this.#notes.say(done.said);
				},
				(error: Error) => this.#notes.say(error.message, true),
			)
			.finally(() => {
				this.#busy = false;
				this.#options.requestRender();
			});
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { muted, accent, line } = paint.tones;
		const scope = this.#all ? "every project" : this.#options.project;
		const count = this.#results
			? ` · ${this.#results.sessions} ${this.#results.sessions === 1 ? "session" : "sessions"}`
			: "";
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "History",
				right: paint.fg(muted, `${scope}${count}`),
				keys: [
					...(this.selected ? ([["↵", "resume"]] as const) : []),
					["↑↓", "choose"],
					["⇥", this.#all ? "this project" : "every project"],
					["esc", "close"],
				],
				said: this.#notes.text(paint),
				most: this.#options.height(),
			},
			(inner, room) => {
				this.#width = inner;
				// Snippets cut for another width, as before the first render or after a resize, are cut again.
				if (this.#results && inner !== this.#searchedWidth && this.#timer === undefined) this.#later();
				const field = `${paint.fg(accent, "❯")} ${this.#input.render(Math.max(10, inner - 2))[0] ?? ""}`;
				const rest = Math.max(4, room - 5);
				const previewRoom = Math.max(3, Math.floor(rest * PREVIEW_SHARE));
				this.#listRoom = Math.max(1, rest - previewRoom);
				const list = this.#list(paint, inner, this.#listRoom);
				const preview = this.#preview(paint, inner, previewRoom);
				if (preview.length === 0) return ["", field, "", ...list, ""];
				return ["", field, "", ...list, paint.fg(line, "─".repeat(inner)), ...preview.slice(0, previewRoom), ""];
			},
		);
	}

	#list(paint: Paint, width: number, room: number): SheetLine[] {
		const { soft, faint } = paint.tones;
		if (!this.#ready) return [paint.fg(soft, "Indexing the sessions…")];
		if (!this.#results) {
			return [
				paint.fg(soft, `Type words to search ${this.#all ? "every project's" : "this project's"} sessions.`),
				paint.fg(faint, 'Your messages, the agent\'s text, its commands and their output; "quote" a phrase.'),
			];
		}
		if (this.#rows.length === 0) return [paint.fg(soft, "No session matches.")];
		const now = this.#now();
		const lines = this.#rows.map((row) =>
			row.kind === "session"
				? { text: this.#sessionLine(paint, row.hit, width, now) }
				: {
						key: row.key,
						text: this.#matchLine(paint, row, width),
						go: () => {
							this.#selected = row.key;
						},
					},
		);
		const selected = lines.findIndex((line) => "key" in line && line.key === this.#selected);
		const shown = scrolled(lines, selected, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows;
	}

	#sessionLine(paint: Paint, hit: SessionHit, width: number, now: number): string {
		const { text, muted, faint } = paint.tones;
		const { session } = hit;
		const tasks = session.digest.tasks.flatMap((id) => this.#options.source.taskName(session.project, id) ?? []);
		const project = this.#all ? `${this.#options.source.projectName(session.project)} · ` : "";
		return twoEnds(
			paint,
			[
				run(ago(session.latest, now), faint),
				run(tasks.length > 0 ? `  ${tasks.join(", ")}` : "", muted),
				run(`  ${sessionLine(session.digest)}`, text),
			],
			[run(`${project}${session.count} ${session.count === 1 ? "match" : "matches"}`, faint)],
			width,
		);
	}

	#matchLine(paint: Paint, row: Extract<Row, { kind: "match" }>, width: number): string {
		const { text, soft, faint } = paint.tones;
		const isHere = row.key === this.#selected;
		const label = run((LABELS[row.match.kind ?? "agent"] ?? "").padEnd(LABEL_WIDTH), faint);
		const terms = this.#results?.query.terms ?? [];
		return listRow(
			paint,
			width,
			isHere,
			[label, ...this.#marked(paint, row.match.snippet, terms, isHere ? text : soft)],
			"",
		);
	}

	/** A plain text with the words searched for lit. */
	#marked(paint: Paint, plain: string, terms: readonly string[], color: Color): Line {
		const line: Line = [];
		let at = 0;
		for (const [start, end] of termRanges(plain, terms)) {
			line.push(run(plain.slice(at, start), color), run(plain.slice(start, end), paint.tones.asks, { bold: true }));
			at = end;
		}
		return [...line, run(plain.slice(at), color)];
	}

	#messagesOf(file: string): HistoryMessage[] | "loading" | "failed" {
		const known = this.#messages.get(file);
		if (known) return known;
		this.#messages.set(file, "loading");
		// The oldest read goes first.
		while (this.#messages.size > KEPT_SESSIONS) this.#messages.delete(this.#messages.keys().next().value as string);
		this.#options.source.messages(file).then(
			(messages) => {
				if (this.#messages.get(file) === "loading") this.#messages.set(file, messages);
				this.#options.requestRender();
			},
			() => {
				this.#messages.set(file, "failed");
				this.#options.requestRender();
			},
		);
		return "loading";
	}

	/** The selected match's message and those around it, the match a third of the way down. */
	#preview(paint: Paint, width: number, rows: number): string[] {
		const selected = this.selected;
		if (!selected) return [];
		const { soft, faint } = paint.tones;
		const messages = this.#messagesOf(selected.hit.session.file);
		if (messages === "loading") return [paint.fg(faint, "…")];
		if (messages === "failed") return [paint.fg(soft, "The session file could not be read.")];
		const at = messages.findIndex((message) => message.entry === selected.match.entry);
		if (at === -1) return [paint.fg(soft, "The session file has changed since it was indexed.")];
		const terms = this.#results?.query.terms ?? [];
		const before: string[] = [];
		for (let index = at - 1; index >= 0 && before.length < rows; index--) {
			before.unshift(...this.#turnLines(paint, messages[index] as HistoryMessage, width, terms, MESSAGE_LINES));
		}
		const after: string[] = [];
		for (let index = at; index < messages.length && after.length < rows; index++) {
			const message = messages[index] as HistoryMessage;
			const match = message.entry === selected.match.entry;
			after.push(...this.#turnLines(paint, message, width, terms, match ? MATCH_LINES : MESSAGE_LINES));
		}
		const above = Math.min(before.length, Math.max(Math.floor(rows / 3), rows - after.length));
		return [...before.slice(before.length - above), ...after].slice(0, rows);
	}

	#turnLines(paint: Paint, message: HistoryMessage, width: number, terms: readonly string[], most: number): string[] {
		const { text, soft, muted, faint, failed, accent } = paint.tones;
		const isYou = message.kind === "you";
		const color: Color = message.failed === true ? failed : isYou ? text : message.kind === "agent" ? soft : muted;
		const inner = Math.max(10, width - LABEL_WIDTH);
		const wrapped = message.text
			.split("\n")
			.flatMap((line) => wrapTextWithAnsi(line, inner))
			.filter((line, index, all) => line.trim() !== "" || (index > 0 && index < all.length - 1));
		const shown = wrapped.length > most ? [...wrapped.slice(0, most - 1), "…"] : wrapped;
		return shown.map((line, index) => {
			const label = run((index === 0 ? LABELS[message.kind] : "").padEnd(LABEL_WIDTH), isYou ? accent : faint);
			return truncateToWidth(twoEnds(paint, [label, ...this.#marked(paint, line, terms, color)], [], width), width, "");
		});
	}
}

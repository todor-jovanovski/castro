// /history in the agent (the spec's "Session history"): searches the project's sessions, or with tab every project's,
// as you type, and lists the matches, the latest first, under their session's when, task and line, with the messages
// around the selected match in a pane below. Enter resumes the match's session, as /resume does.
import {
	type Color,
	type Component,
	Input,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { ActionDone } from "../tasks/task-view.ts";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { Frames } from "../tui/motion.ts";
import { Notes, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/palette.ts";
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
	readonly #now: () => number;
	readonly #frames: Frames;
	readonly #notes: Notes;
	readonly #input = new Input({ prompt: "", placeholder: "" });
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
		this.#frames = new Frames(options.requestRender, this.#now);
		this.#notes = new Notes(this.#frames, this.#now);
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
		this.#frames.dispose();
	}

	invalidate(): void {}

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
		return Math.max(40, this.#width - LABEL_WIDTH - 5);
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
		return framed(paint, width, (inner) => this.#content(paint, inner, this.#options.height() - 2));
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		this.#width = width;
		// Snippets cut for another width, as before the first render or after a resize, are cut again.
		if (this.#results && width !== this.#searchedWidth && this.#timer === undefined) this.#later();
		const { subtle, highlightMed, foam } = paint.colors;
		const scope = this.#all ? "every project" : this.#options.project;
		const count = this.#results
			? ` · ${this.#results.sessions} ${this.#results.sessions === 1 ? "session" : "sessions"}`
			: "";
		const header = overlayHeader(paint, width, "history", paint.fg(subtle, `${scope}${count}`));
		const prompt = ` ${paint.fg(foam, "›")} `;
		const field = this.#input.render(Math.max(10, width - visibleWidth(prompt)))[0] ?? "";
		const query = [prompt + field, paint.fg(highlightMed, "─".repeat(width))];
		const footer = [
			paint.fg(highlightMed, "─".repeat(width)),
			...this.#notes.render(paint, width),
			...this.#keys(paint, width),
		];
		const room = Math.max(4, rows - header.length - query.length - footer.length);
		const previewRoom = Math.max(3, Math.floor(room * PREVIEW_SHARE));
		const listRoom = Math.max(1, room - previewRoom - 1);
		this.#listRoom = listRoom;
		const list = this.#list(paint, width, listRoom);
		while (list.length < listRoom) list.push("");
		const preview = this.#preview(paint, width, previewRoom);
		while (preview.length < previewRoom) preview.push("");
		return [
			...header,
			...query,
			...list.slice(0, listRoom),
			paint.fg(highlightMed, "─".repeat(width)),
			...preview.slice(0, previewRoom),
			...footer,
		].map((line) => truncateToWidth(line, width, ""));
	}

	#keys(paint: Paint, width: number): string[] {
		return keyHints(paint, width, [
			...(this.selected ? ([["enter", "resume"]] as const) : []),
			["↑↓", "select"],
			["tab", this.#all ? "this project" : "every project"],
			["esc", "close"],
		]);
	}

	#list(paint: Paint, width: number, room: number): string[] {
		const { subtle, muted } = paint.colors;
		const hint = (text: string) => ["", `   ${paint.fg(subtle, text)}`];
		if (!this.#ready) return hint("Indexing the sessions…");
		if (!this.#results) {
			return [
				...hint(`Type words to search ${this.#all ? "every project's" : "this project's"} sessions.`),
				`   ${paint.fg(muted, 'Your messages, the agent\'s text, its commands and their output; "quote" a phrase.')}`,
			];
		}
		if (this.#rows.length === 0) return hint("No session matches.");
		const now = this.#now();
		const lines = this.#rows.map((row) =>
			row.kind === "session"
				? { text: this.#sessionLine(paint, row.hit, width, now) }
				: { key: row.key, text: this.#matchLine(paint, row) },
		);
		const selected = lines.findIndex((line) => "key" in line && line.key === this.#selected);
		const shown = scrolled(lines, selected, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows.map((line) => line.text);
	}

	#sessionLine(paint: Paint, hit: SessionHit, width: number, now: number): string {
		const { text, subtle, muted, iris } = paint.colors;
		const { session } = hit;
		const tasks = session.digest.tasks.flatMap((id) => this.#options.source.taskName(session.project, id) ?? []);
		const right = [
			this.#all ? paint.fg(subtle, this.#options.source.projectName(session.project)) : "",
			paint.fg(muted, `${session.count} ${session.count === 1 ? "match" : "matches"}`),
		]
			.filter(Boolean)
			.join(paint.fg(muted, " · "));
		const lead = ` ${paint.fg(subtle, ago(session.latest, now))}${tasks.length > 0 ? `  ${paint.style(tasks.join(", "), { fg: iris })}` : ""}  `;
		const room = Math.max(10, width - visibleWidth(lead) - visibleWidth(right) - 2);
		const left = `${lead}${paint.fg(text, truncateToWidth(sessionLine(session.digest), room, "…"))}`;
		return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}

	#matchLine(paint: Paint, row: Extract<Row, { kind: "match" }>): string {
		const { text, subtle, iris } = paint.colors;
		const selected = row.key === this.#selected;
		const mark = selected ? paint.fg(iris, "▌") : " ";
		const label = paint.fg(subtle, (LABELS[row.match.kind ?? "agent"] ?? "").padEnd(LABEL_WIDTH));
		const room = this.#snippetWidth();
		const terms = this.#results?.query.terms ?? [];
		return `  ${mark} ${label}${this.#marked(paint, truncateToWidth(row.match.snippet, room, "…"), terms, selected ? text : subtle)}`;
	}

	/** A plain text with the words searched for marked. */
	#marked(paint: Paint, plain: string, terms: readonly string[], color: Color): string {
		const { gold } = paint.colors;
		let out = "";
		let at = 0;
		for (const [start, end] of termRanges(plain, terms)) {
			out += paint.fg(color, plain.slice(at, start)) + paint.style(plain.slice(start, end), { fg: gold, bold: true });
			at = end;
		}
		return out + paint.fg(color, plain.slice(at));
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
		const { subtle, muted } = paint.colors;
		const messages = this.#messagesOf(selected.hit.session.file);
		if (messages === "loading") return [`  ${paint.fg(muted, "…")}`];
		if (messages === "failed") return [`  ${paint.fg(subtle, "The session file could not be read.")}`];
		const at = messages.findIndex((message) => message.entry === selected.match.entry);
		if (at === -1) return [`  ${paint.fg(subtle, "The session file has changed since it was indexed.")}`];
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
		const { text, subtle, muted, love, foam } = paint.colors;
		const color: Color =
			message.failed === true ? love : message.kind === "you" ? foam : message.kind === "agent" ? text : subtle;
		const inner = Math.max(10, width - LABEL_WIDTH - 3);
		const wrapped = message.text
			.split("\n")
			.flatMap((line) => wrapTextWithAnsi(line, inner))
			.filter((line, index, all) => line.trim() !== "" || (index > 0 && index < all.length - 1));
		const shown = wrapped.length > most ? [...wrapped.slice(0, most - 1), "…"] : wrapped;
		return shown.map((line, index) => {
			const label =
				index === 0
					? paint.fg(message.kind === "you" ? foam : muted, LABELS[message.kind].padEnd(LABEL_WIDTH))
					: " ".repeat(LABEL_WIDTH);
			return `  ${label} ${this.#marked(paint, line, terms, color)}`;
		});
	}
}

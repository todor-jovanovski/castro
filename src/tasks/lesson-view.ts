// /lessons in the agent (the spec's "Who writes memory"): the proposals waiting for review first, then the accepted
// lessons for every project and those for this one, with the selected one's text, why it was proposed, the lessons a
// merge replaces and a preference's diff in a pane below. Enter accepts a proposal, e edits one in the editor and r
// rejects one; s moves a lesson between every project and this one; x retires a lesson, and space marks some that m
// merges into one. a shows the retired ones, from which o restores one. The header says how much of the index's budget
// the accepted lessons take, and asks you to merge or retire some past it.
import {
	type Color,
	type Component,
	decodePrintableKey,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { ago } from "../tui/meters.ts";
import { Frames } from "../tui/motion.ts";
import { Notes, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/palette.ts";
import { INDEX_TOKEN_CAP, indexTokens, type Lesson, type PreferenceChange, type PreviewLine } from "./lessons.ts";
import type { ActionDone } from "./task-view.ts";

export interface LessonListSource {
	/** The project's lessons, whatever their status. */
	lessons(): Lesson[];
	watch(changed: () => void): () => void;
	/** A task's name, by its id. */
	taskName(id: string): string | undefined;
	/** A preference's change as a diff of the file as it is now. */
	preview(change: PreferenceChange): { lines: PreviewLine[]; problem?: string };
	/** A path as it is shown. */
	shortPath(path: string): string;
}

export interface LessonActions {
	accept(lesson: Lesson): Promise<ActionDone>;
	reject(lesson: Lesson): Promise<ActionDone>;
	edit(lesson: Lesson): Promise<ActionDone>;
	retire(lesson: Lesson): Promise<ActionDone>;
	restore(lesson: Lesson): Promise<ActionDone>;
	/** Moves a lesson between every project and this one. */
	move(lesson: Lesson): Promise<ActionDone>;
	merge(lessons: Lesson[]): Promise<ActionDone>;
}

export interface LessonViewOptions {
	source: LessonListSource;
	actions: LessonActions;
	project: string;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	now?: () => number;
}

type Row = { kind: "heading"; text: string } | { kind: "lesson"; lesson: Lesson };

/** The share of the overlay the pane of the selected lesson takes. */
const DETAIL_SHARE = 0.45;

export class LessonView implements Component {
	readonly #options: LessonViewOptions;
	readonly #now: () => number;
	readonly #frames: Frames;
	readonly #notes: Notes;
	readonly #stopWatching: () => void;
	readonly #marked = new Set<string>();
	#all: Lesson[] = [];
	#rows: Row[] = [];
	#retired = false;
	#selected: string | undefined;
	#scroll = 0;
	#busy = false;
	#previews = new Map<string, { lines: PreviewLine[]; problem?: string }>();

	constructor(options: LessonViewOptions) {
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
		this.#all = this.#options.source.lessons();
		this.#previews.clear();
		const of = (status: Lesson["status"]) => this.#all.filter((lesson) => lesson.status === status);
		const rows = (lessons: Lesson[]) => lessons.map((lesson) => ({ kind: "lesson" as const, lesson }));
		const section = (text: string, lessons: Lesson[]): Row[] =>
			lessons.length > 0 ? [{ kind: "heading", text }, ...rows(lessons)] : [];
		if (this.#retired) this.#rows = rows(of("retired"));
		else {
			const accepted = of("accepted");
			this.#rows = [
				...section("to review", of("proposed")),
				...section(
					"for every project",
					accepted.filter((lesson) => lesson.scope === "general"),
				),
				...section(
					`for ${this.#options.project}`,
					accepted.filter((lesson) => lesson.scope === "project"),
				),
			];
		}
		const ordered = this.#ordered();
		for (const id of this.#marked) if (!ordered.some((lesson) => lesson.id === id)) this.#marked.delete(id);
		if (!ordered.some((lesson) => lesson.id === this.#selected)) this.#selected = ordered[0]?.id;
	}

	#ordered(): Lesson[] {
		return this.#rows.flatMap((row) => (row.kind === "lesson" ? [row.lesson] : []));
	}

	get selected(): Lesson | undefined {
		return this.#ordered().find((lesson) => lesson.id === this.#selected);
	}

	#move(step: number): void {
		const ordered = this.#ordered();
		if (ordered.length === 0) return;
		const index = Math.max(
			0,
			ordered.findIndex((lesson) => lesson.id === this.#selected),
		);
		this.#selected = ordered[Math.min(ordered.length - 1, Math.max(0, index + step))]?.id;
	}

	/** Reviews a proposal, then selects the one that takes its place in the queue, so Enter goes through it. */
	#review(lesson: Lesson, run: () => Promise<ActionDone>): void {
		const waiting = () => this.#ordered().filter((each) => each.status === "proposed");
		const place = waiting().findIndex((each) => each.id === lesson.id);
		this.#act(run, () => {
			const left = waiting();
			const next = left[Math.min(place, left.length - 1)];
			if (next && this.selected?.status !== "proposed") this.#selected = next.id;
		});
	}

	#act(run: () => Promise<ActionDone>, then?: () => void): void {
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
				then?.();
				this.#options.requestRender();
			});
	}

	handleInput(data: string): void {
		const typed = decodePrintableKey(data) ?? data;
		const lesson = this.selected;
		const { actions } = this.#options;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "a") {
			this.#retired = !this.#retired;
			this.#marked.clear();
			this.#selected = undefined;
			this.#refresh();
		} else if (typed === "m" && !this.#retired) {
			const marked = this.#ordered().filter((each) => this.#marked.has(each.id));
			if (marked.length < 2) this.#notes.say("Space marks the lessons to merge, two or more");
			else if (marked.some((each) => each.scope !== marked[0]?.scope))
				this.#notes.say("Merge lessons of one scope; s moves a lesson between every project and this one");
			else this.#act(() => actions.merge(marked));
		} else if (typed === "s" && lesson && lesson.kind === "lesson" && lesson.status !== "retired") {
			this.#act(() => actions.move(lesson));
		} else if (lesson?.status === "proposed") {
			if (matchesKey(data, "enter")) this.#review(lesson, () => actions.accept(lesson));
			else if (typed === "e") this.#act(() => actions.edit(lesson));
			else if (typed === "r") this.#review(lesson, () => actions.reject(lesson));
		} else if (lesson?.status === "accepted") {
			if (typed === "e") this.#act(() => actions.edit(lesson));
			else if (typed === "x") this.#act(() => actions.retire(lesson));
			else if (data === " ") {
				if (this.#marked.has(lesson.id)) this.#marked.delete(lesson.id);
				else this.#marked.add(lesson.id);
				this.#move(1);
			}
		} else if (lesson?.status === "retired") {
			if (typed === "o") this.#act(() => actions.restore(lesson));
			else if (typed === "e") this.#act(() => actions.edit(lesson));
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		return framed(paint, width, (inner) => this.#content(paint, inner, this.#options.height() - 2));
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		const now = this.#now();
		const { subtle, muted, highlightMed, iris, gold } = paint.colors;
		const waiting = this.#all.filter((lesson) => lesson.status === "proposed").length;
		const accepted = this.#all.filter((lesson) => lesson.status === "accepted" && lesson.kind === "lesson").length;
		const tokens = indexTokens(this.#all);
		const budget = `${accepted} ${accepted === 1 ? "lesson" : "lessons"}, about ${tokens.toLocaleString("en-US")} of ${INDEX_TOKEN_CAP.toLocaleString("en-US")} tokens`;
		const right = [
			paint.fg(subtle, `${this.#options.project} · ${waiting} to review · `),
			tokens > INDEX_TOKEN_CAP ? paint.fg(gold, `${budget}: merge or retire some`) : paint.fg(subtle, budget),
		].join("");
		const header = overlayHeader(paint, width, this.#retired ? "retired lessons" : "lessons", right);
		const footer = [
			paint.fg(highlightMed, "─".repeat(width)),
			...this.#notes.render(paint, width),
			...this.#keys(paint, width),
		];
		const room = Math.max(4, rows - header.length - footer.length);
		const detailRoom = Math.max(3, Math.floor(room * DETAIL_SHARE));
		const listRoom = Math.max(1, room - detailRoom - 1);
		let list: string[];
		if (this.#rows.length === 0) {
			list = [
				"",
				`   ${paint.fg(subtle, this.#retired ? "No retired lessons." : "No lessons, and no proposals waiting.")}`,
				`   ${paint.fg(muted, this.#retired ? "" : "The agent proposes one now and then: a tip that keeps it from repeating a mistake.")}`,
			];
		} else {
			const lines = this.#rows.map((row) =>
				row.kind === "heading"
					? { text: ` ${paint.style(row.text, { fg: iris, bold: true })}` }
					: { id: row.lesson.id, text: this.#line(paint, row.lesson, width, now) },
			);
			const selected = lines.findIndex((line) => "id" in line && line.id === this.#selected);
			const shown = scrolled(lines, selected, listRoom, this.#scroll);
			this.#scroll = shown.scroll;
			list = shown.rows.map((line) => line.text);
		}
		while (list.length < listRoom) list.push("");
		const detail = this.#detail(paint, width, detailRoom);
		while (detail.length < detailRoom) detail.push("");
		return [...header, ...list.slice(0, listRoom), paint.fg(highlightMed, "─".repeat(width)), ...detail, ...footer].map(
			(line) => truncateToWidth(line, width, ""),
		);
	}

	#keys(paint: Paint, width: number): string[] {
		const lesson = this.selected;
		if (this.#retired)
			return keyHints(paint, width, [
				...(lesson ? ([["o", "restore"]] as const) : []),
				...(lesson ? ([["e", "edit"]] as const) : []),
				["a", "lessons"],
				["q", "close"],
			]);
		const move: [string, string][] =
			lesson?.kind === "lesson" ? [["s", lesson.scope === "general" ? "this project only" : "every project"]] : [];
		if (lesson?.status === "proposed")
			return keyHints(paint, width, [
				["enter", "accept"],
				["e", "edit"],
				["r", "reject"],
				...move,
				["a", "retired"],
				["q", "close"],
			]);
		if (lesson)
			return keyHints(paint, width, [
				["e", "edit"],
				["x", "retire"],
				...move,
				["space", "mark"],
				...(this.#marked.size >= 2 ? ([["m", `merge ${this.#marked.size}`]] as const) : []),
				["a", "retired"],
				["q", "close"],
			]);
		return keyHints(paint, width, [
			["a", "retired"],
			["q", "close"],
		]);
	}

	#line(paint: Paint, lesson: Lesson, width: number, now: number): string {
		const { iris, text, subtle, muted, foam, rose } = paint.colors;
		const selected = lesson.id === this.#selected;
		const mark = selected ? paint.fg(iris, "▌") : " ";
		const dot = this.#marked.has(lesson.id) ? paint.fg(foam, "●") : " ";
		const task = lesson.task ? this.#options.source.taskName(lesson.task) : undefined;
		// Accepted lessons show under their scope's heading; the others say theirs.
		const scope =
			lesson.status === "accepted" || lesson.kind === "preference"
				? ""
				: paint.fg(subtle, lesson.scope === "general" ? "every project" : this.#options.project);
		const facts = [
			lesson.kind === "preference" ? paint.fg(rose, "preference") : "",
			scope,
			lesson.status === "proposed" && task ? paint.fg(subtle, task) : "",
			paint.fg(muted, `${ago(lesson.accepted ?? lesson.added, now)} ago`),
		].filter(Boolean);
		const right = facts.join(paint.fg(muted, " · "));
		const lead = ` ${mark}${dot} `;
		const room = Math.max(10, width - visibleWidth(lead) - visibleWidth(right) - 2);
		const title = lesson.title || lesson.text.split("\n")[0] || "";
		const shown = paint.style(truncateToWidth(title, room, "…"), { fg: selected ? text : subtle, bold: selected });
		const left = `${lead}${shown}`;
		return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}

	#preview(lesson: Lesson, change: PreferenceChange): { lines: PreviewLine[]; problem?: string } {
		let preview = this.#previews.get(lesson.id);
		if (!preview) {
			preview = this.#options.source.preview(change);
			this.#previews.set(lesson.id, preview);
		}
		return preview;
	}

	/** The selected lesson's pane: its text or a preference's diff, why it was proposed, and what a merge replaces. */
	#detail(paint: Paint, width: number, rows: number): string[] {
		const lesson = this.selected;
		if (!lesson) return [];
		const { text, subtle, muted, love, foam, pine } = paint.colors;
		const inner = Math.max(10, width - 4);
		const wrapped = (content: string, color: Color) =>
			content.split("\n").flatMap((line) => wrapTextWithAnsi(line, inner).map((part) => `  ${paint.fg(color, part)}`));
		const lines: string[] = [];
		const change = lesson.change;
		if (change) {
			lines.push(`  ${paint.fg(pine, this.#options.source.shortPath(change.file))}`);
			const preview = lesson.status === "proposed" ? this.#preview(lesson, change) : undefined;
			if (preview?.problem) lines.push(...wrapped(`${preview.problem}; e edits the change, r rejects it`, love));
			for (const line of preview?.lines ?? []) {
				const [sign, color]: [string, Color] =
					line.kind === "removed" ? ["-", love] : line.kind === "added" ? ["+", foam] : [" ", muted];
				lines.push(`  ${paint.fg(color, `${sign} ${truncateToWidth(line.text, inner - 2, "…")}`)}`);
			}
		}
		if (lesson.text) lines.push(...wrapped(lesson.text, text));
		if (lesson.why) lines.push("", ...wrapped(`Why: ${lesson.why}`, subtle));
		if (lesson.replaces.length > 0) {
			const titles = lesson.replaces.map((id) => this.#all.find((each) => each.id === id)?.title ?? id);
			lines.push("", ...wrapped(`Replaces: ${titles.join("; ")}`, muted));
		}
		if (lines[0] === "") lines.shift();
		if (lines.length <= rows) return lines;
		return [...lines.slice(0, rows - 1), `  ${paint.fg(muted, "… e opens the whole of it")}`];
	}
}

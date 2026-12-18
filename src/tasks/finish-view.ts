// The one dialog finishing a task asks (the spec's "Tasks and sessions"): its outcome, when you finish it yourself, what
// becomes of each idea it took up, its lesson proposals still waiting, to accept, reject or leave for later, which they
// are until you choose, and whether to delete its local branches and the worktrees made for it, each ticked only when
// nothing would be lost, with what it would lose. Enter finishes; Esc leaves everything as it is. A handoff that sets
// it aside takes what you chose so far, and the dialog opens again with it in the continued session.
import {
	type Component,
	Input,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { Frames, spinnerFrame } from "../tui/motion.ts";
import type { Paint } from "../tui/palette.ts";
import type { DeleteChoice, FinishingPlan } from "./finishing.ts";
import type { Idea } from "./ideas.ts";
import type { Lesson } from "./lessons.ts";

export type IdeaFate = "done" | "delete" | "open";
export type LessonFate = "later" | "accept" | "reject";

const FATES: readonly IdeaFate[] = ["done", "delete", "open"];
const FATE_TEXT: Record<IdeaFate, string> = { done: "done", delete: "delete it", open: "open again" };
const LESSON_FATES: readonly LessonFate[] = ["later", "accept", "reject"];
/** How many lines of the selected proposal's text show below it. */
const LESSON_LINES = 3;

export interface FinishChoices {
	outcome: string;
	fates: Map<string, IdeaFate>;
	lessonFates: Map<string, LessonFate>;
	ticked: DeleteChoice[];
}

/** What the dialog holds, to open it again as you left it, as in the session a handoff carries on in. */
export interface FinishState {
	outcome: string;
	fates: Map<string, IdeaFate>;
	lessonFates: Map<string, LessonFate>;
	/** What was ticked to delete, each as choiceKey says, or the plan's own ticks when it was not known yet. */
	ticked?: string[];
	selected: number;
}

/** A choice to delete, as the same branch or worktree is known by in a plan made again. */
function choiceKey(choice: DeleteChoice): string {
	return `${choice.kind} ${choice.target}`;
}

/** The next of some choices, or the one before with step -1, going round. */
function cycled<T>(choices: readonly T[], current: T, step: number): T {
	const index = Math.max(0, choices.indexOf(current));
	return choices[(index + step + choices.length) % choices.length] as T;
}

export interface FinishViewOptions {
	task: string;
	/** Whether to ask for the outcome, as when you finish the task yourself. */
	askOutcome: boolean;
	/** Whether the task is finished already, as when the agent finished it, so Esc only skips the rest. */
	finished: boolean;
	ideas: readonly Idea[];
	/** Its lesson proposals still waiting for review. */
	lessons: readonly Lesson[];
	plan: Promise<FinishingPlan>;
	/** What you chose before a handoff set the dialog aside. */
	restore?: FinishState;
	paint: () => Paint;
	requestRender: () => void;
	done: (choices: FinishChoices | undefined) => void;
	height: () => number;
}

type Item =
	| { kind: "outcome" }
	| { kind: "idea"; idea: Idea }
	| { kind: "lesson"; lesson: Lesson }
	| { kind: "choice"; choice: DeleteChoice };

export class FinishView implements Component {
	readonly #options: FinishViewOptions;
	readonly #frames: Frames;
	readonly #outcome = new Input({ prompt: "", placeholder: "what came of it, as Merged as #30" });
	readonly #fates = new Map<string, IdeaFate>();
	readonly #lessonFates = new Map<string, LessonFate>();
	readonly #ticked = new Set<DeleteChoice>();
	#plan: FinishingPlan | undefined;
	#planError: string | undefined;
	#selected = 0;
	#scroll = 0;

	constructor(options: FinishViewOptions) {
		this.#options = options;
		this.#frames = new Frames(options.requestRender);
		this.#frames.hold("loading", true);
		const { restore } = options;
		for (const idea of options.ideas) this.#fates.set(idea.id, restore?.fates.get(idea.id) ?? "done");
		for (const lesson of options.lessons) {
			this.#lessonFates.set(lesson.id, restore?.lessonFates.get(lesson.id) ?? "later");
		}
		if (restore) {
			this.#outcome.setValue(restore.outcome);
			this.#selected = restore.selected;
		}
		this.#outcome.focused = this.#items()[this.#selected]?.kind === "outcome";
		options.plan
			.then(
				(plan) => {
					this.#plan = plan;
					const ticked = restore?.ticked;
					for (const choice of plan.choices) {
						if (ticked ? ticked.includes(choiceKey(choice)) : choice.ticked) this.#ticked.add(choice);
					}
				},
				(error: Error) => {
					this.#planError = error.message;
				},
			)
			.finally(() => {
				// What was selected in a plan made earlier may be past the end of this one.
				this.#selected = Math.min(this.#selected, Math.max(0, this.#items().length - 1));
				this.#frames.hold("loading", false);
				options.requestRender();
			});
	}

	dispose(): void {
		this.#frames.dispose();
	}

	/** What you chose so far, to open the dialog again with. */
	state(): FinishState {
		return {
			outcome: this.#outcome.getValue(),
			fates: new Map(this.#fates),
			lessonFates: new Map(this.#lessonFates),
			ticked: this.#plan ? [...this.#ticked].map(choiceKey) : this.#options.restore?.ticked,
			selected: this.#selected,
		};
	}

	invalidate(): void {}

	#items(): Item[] {
		return [
			...(this.#options.askOutcome ? [{ kind: "outcome" as const }] : []),
			...this.#options.ideas.map((idea) => ({ kind: "idea" as const, idea })),
			...this.#options.lessons.map((lesson) => ({ kind: "lesson" as const, lesson })),
			...(this.#plan?.choices ?? []).map((choice) => ({ kind: "choice" as const, choice })),
		];
	}

	handleInput(data: string): void {
		const items = this.#items();
		const item = items[this.#selected];
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#options.done(undefined);
		else if (matchesKey(data, "enter")) {
			if (!this.#plan && !this.#planError) return;
			this.#options.done({
				outcome: this.#outcome.getValue().trim(),
				fates: this.#fates,
				lessonFates: this.#lessonFates,
				ticked: [...this.#ticked],
			});
		} else if (matchesKey(data, "up")) this.#selected = Math.max(0, this.#selected - 1);
		else if (matchesKey(data, "down") || matchesKey(data, "tab"))
			this.#selected = Math.min(items.length - 1, this.#selected + 1);
		else if (item?.kind === "outcome") this.#outcome.handleInput(data);
		else if (item?.kind === "idea" && (data === " " || matchesKey(data, "right") || matchesKey(data, "left"))) {
			const step = matchesKey(data, "left") ? -1 : 1;
			this.#fates.set(item.idea.id, cycled(FATES, this.#fates.get(item.idea.id) ?? "done", step));
		} else if (item?.kind === "lesson" && (data === " " || matchesKey(data, "right") || matchesKey(data, "left"))) {
			const step = matchesKey(data, "left") ? -1 : 1;
			const fate = this.#lessonFates.get(item.lesson.id) ?? "later";
			this.#lessonFates.set(item.lesson.id, cycled(LESSON_FATES, fate, step));
		} else if (item?.kind === "choice" && data === " ") {
			if (this.#ticked.has(item.choice)) this.#ticked.delete(item.choice);
			else this.#ticked.add(item.choice);
		}
		this.#outcome.focused = this.#items()[this.#selected]?.kind === "outcome";
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		return framed(paint, width, (inner) => this.#content(paint, inner));
	}

	#content(paint: Paint, width: number): string[] {
		const { iris, text, subtle, muted, highlightMed, love, gold, foam } = paint.colors;
		const items = this.#items();
		// Each line of the body, with the item it belongs to: its own lines, and its section's heading if it comes first.
		const body: { text: string; item?: number }[] = [];
		const mark = (index: number) => (index === this.#selected ? paint.fg(iris, "▌") : " ");
		const line = (content: string, item?: number) => body.push({ text: content, item });
		let index = 0;
		const section = (title: string, hasItems: boolean) => {
			const item = hasItems ? index : undefined;
			line("", item);
			line(` ${paint.style(title, { fg: iris, bold: true })}`, item);
		};
		const choiceRow = (lead: string, title: string, choice: string, item: number) => {
			const room = Math.max(10, width - visibleWidth(lead) - visibleWidth(choice) - 3);
			const left = `${lead}${paint.fg(text, truncateToWidth(title, room, "…"))}`;
			line(`${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(choice) - 1))}${choice}`, item);
		};
		if (this.#options.askOutcome) {
			section("Outcome", true);
			const field = this.#outcome.render(Math.max(10, width - 6))[0] ?? "";
			line(` ${mark(index)}  ${field}`, index++);
		}
		if (this.#options.ideas.length > 0) {
			section("Ideas it took up", true);
			for (const idea of this.#options.ideas) {
				const fate = this.#fates.get(idea.id) ?? "done";
				const choice = `${paint.fg(muted, "‹")} ${paint.fg(fate === "delete" ? love : foam, FATE_TEXT[fate])} ${paint.fg(muted, "›")}`;
				choiceRow(` ${mark(index)}  `, idea.title || idea.text, choice, index++);
			}
		}
		if (this.#options.lessons.length > 0) {
			section("Lessons it proposed", true);
			for (const lesson of this.#options.lessons) {
				const fate = this.#lessonFates.get(lesson.id) ?? "later";
				const color = fate === "reject" ? love : fate === "accept" ? foam : subtle;
				const choice = `${paint.fg(muted, "‹")} ${paint.fg(color, fate)} ${paint.fg(muted, "›")}`;
				const item = index++;
				const kind = lesson.kind === "preference" ? "preference: " : "";
				choiceRow(` ${mark(item)}  `, `${kind}${lesson.title}`, choice, item);
				const content = lesson.text || lesson.change?.new || "";
				if (item !== this.#selected || !content) continue;
				const wrapped = content.split("\n").flatMap((each) => wrapTextWithAnsi(each, Math.max(10, width - 8)));
				const shown = wrapped.slice(0, LESSON_LINES);
				if (wrapped.length > LESSON_LINES) shown[LESSON_LINES - 1] = `${shown[LESSON_LINES - 1] ?? ""} …`;
				for (const each of shown) line(`      ${paint.fg(muted, each)}`, item);
			}
		}
		section("Delete", (this.#plan?.choices.length ?? 0) > 0);
		if (this.#planError) line(`    ${paint.fg(love, `Could not tell what deleting would lose: ${this.#planError}`)}`);
		else if (!this.#plan)
			line(`    ${paint.fg(iris, spinnerFrame(Date.now()))} ${paint.fg(subtle, "Checking what deleting would lose…")}`);
		else if (this.#plan.choices.length === 0)
			line(`    ${paint.fg(muted, "No local branches or worktrees of its own.")}`);
		else
			for (const choice of this.#plan.choices) {
				const box = this.#ticked.has(choice) ? paint.fg(foam, "[x]") : paint.fg(muted, "[ ]");
				const what = `${choice.kind === "branch" ? "branch" : "worktree"} ${choice.target}`;
				const why = choice.loss
					? paint.fg(gold, ` - ${choice.loss}`)
					: choice.note
						? paint.fg(muted, ` - ${choice.note}`)
						: "";
				line(` ${mark(index)}  ${box} ${paint.fg(text, what)}${why}`, index++);
			}
		line("");
		// What follows the last item, such as a section with none of its own, shows with it, so moving down reaches it.
		const lastTagged = body.findLastIndex((each) => each.item !== undefined);
		for (const each of body.slice(lastTagged + 1)) each.item = items.length > 0 ? items.length - 1 : undefined;
		const keys: [string, string][] = [
			["enter", "finish"],
			["↑↓", "move"],
		];
		if (items.some((item) => item.kind !== "outcome")) keys.push(["space", "change"]);
		keys.push(["esc", this.#options.finished ? "skip" : "cancel"]);
		// The body scrolls between the header and the keys, which always show, keeping the selected item in view.
		const [title = ""] = overlayHeader(paint, width, `finish ${this.#options.task}`);
		const hints = keyHints(paint, width, keys);
		// The frame, the title and the two rules besides the keys.
		const room = Math.max(3, this.#options.height() - 2 - 3 - hints.length);
		const first = body.findIndex((each) => each.item === this.#selected);
		const last = body.findLastIndex((each) => each.item === this.#selected);
		if (first !== -1 && first < this.#scroll) this.#scroll = first;
		if (last !== -1 && last >= this.#scroll + room) this.#scroll = Math.min(first, last - room + 1);
		this.#scroll = Math.max(0, Math.min(this.#scroll, body.length - room));
		const above = this.#scroll;
		const below = Math.max(0, body.length - room - above);
		const rule = (more: string) => {
			const note = more ? ` ${more} ` : "";
			return `${paint.fg(highlightMed, "─".repeat(Math.max(0, width - visibleWidth(note) - 2)))}${paint.fg(muted, note)}${paint.fg(highlightMed, "──")}`;
		};
		return [
			title,
			rule(above > 0 ? `↑ ${above} more` : ""),
			...body.slice(above, above + room).map((each) => each.text),
			rule(below > 0 ? `↓ ${below} more` : ""),
			...hints,
		].map((each) => truncateToWidth(each, width, ""));
	}
}

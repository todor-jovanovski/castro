// The one dialog finishing a task asks (the spec's "Tasks and sessions"): its outcome, when you finish it yourself, what
// becomes of each idea it took up, and whether to delete its local branches and the worktrees made for it, each ticked
// only when nothing would be lost, with what it would lose. Enter finishes; Esc leaves everything as it is.
import { type Component, Input, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { framed, keyHints, overlayHeader } from "../tui/frame.ts";
import { Frames, spinnerFrame } from "../tui/motion.ts";
import type { Paint } from "../tui/palette.ts";
import type { DeleteChoice, FinishingPlan } from "./finishing.ts";
import type { Idea } from "./ideas.ts";

export type IdeaFate = "done" | "delete" | "open";

const FATES: readonly IdeaFate[] = ["done", "delete", "open"];
const FATE_TEXT: Record<IdeaFate, string> = { done: "done", delete: "delete it", open: "open again" };

export interface FinishChoices {
	outcome: string;
	fates: Map<string, IdeaFate>;
	ticked: DeleteChoice[];
}

export interface FinishViewOptions {
	task: string;
	/** Whether to ask for the outcome, as when you finish the task yourself. */
	askOutcome: boolean;
	/** Whether the task is finished already, as when the agent finished it, so Esc only skips the rest. */
	finished: boolean;
	ideas: readonly Idea[];
	plan: Promise<FinishingPlan>;
	paint: () => Paint;
	requestRender: () => void;
	done: (choices: FinishChoices | undefined) => void;
	height: () => number;
}

type Item = { kind: "outcome" } | { kind: "idea"; idea: Idea } | { kind: "choice"; choice: DeleteChoice };

export class FinishView implements Component {
	readonly #options: FinishViewOptions;
	readonly #frames: Frames;
	readonly #outcome = new Input({ prompt: "", placeholder: "what came of it, as Merged as #30" });
	readonly #fates = new Map<string, IdeaFate>();
	readonly #ticked = new Set<DeleteChoice>();
	#plan: FinishingPlan | undefined;
	#planError: string | undefined;
	#selected = 0;

	constructor(options: FinishViewOptions) {
		this.#options = options;
		this.#frames = new Frames(options.requestRender);
		this.#frames.hold("loading", true);
		this.#outcome.focused = options.askOutcome;
		for (const idea of options.ideas) this.#fates.set(idea.id, "done");
		options.plan
			.then(
				(plan) => {
					this.#plan = plan;
					for (const choice of plan.choices) if (choice.ticked) this.#ticked.add(choice);
				},
				(error: Error) => {
					this.#planError = error.message;
				},
			)
			.finally(() => {
				this.#frames.hold("loading", false);
				options.requestRender();
			});
	}

	dispose(): void {
		this.#frames.dispose();
	}

	invalidate(): void {}

	#items(): Item[] {
		return [
			...(this.#options.askOutcome ? [{ kind: "outcome" as const }] : []),
			...this.#options.ideas.map((idea) => ({ kind: "idea" as const, idea })),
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
				ticked: [...this.#ticked],
			});
		} else if (matchesKey(data, "up")) this.#selected = Math.max(0, this.#selected - 1);
		else if (matchesKey(data, "down") || matchesKey(data, "tab"))
			this.#selected = Math.min(items.length - 1, this.#selected + 1);
		else if (item?.kind === "outcome") this.#outcome.handleInput(data);
		else if (item?.kind === "idea" && (data === " " || matchesKey(data, "right") || matchesKey(data, "left"))) {
			const fate = this.#fates.get(item.idea.id) ?? "done";
			const step = matchesKey(data, "left") ? FATES.length - 1 : 1;
			this.#fates.set(item.idea.id, FATES[(FATES.indexOf(fate) + step) % FATES.length] ?? "done");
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
		const lines = [...overlayHeader(paint, width, `finish ${this.#options.task}`)];
		const items = this.#items();
		const mark = (index: number) => (index === this.#selected ? paint.fg(iris, "▌") : " ");
		const section = (title: string) => {
			lines.push("", ` ${paint.style(title, { fg: iris, bold: true })}`);
		};
		let index = 0;
		if (this.#options.askOutcome) {
			section("Outcome");
			const field = this.#outcome.render(Math.max(10, width - 6))[0] ?? "";
			lines.push(` ${mark(index++)}  ${field}`);
		}
		if (this.#options.ideas.length > 0) {
			section("Ideas it took up");
			for (const idea of this.#options.ideas) {
				const fate = this.#fates.get(idea.id) ?? "done";
				const choice = `${paint.fg(muted, "‹")} ${paint.fg(fate === "delete" ? love : foam, FATE_TEXT[fate])} ${paint.fg(muted, "›")}`;
				const lead = ` ${mark(index++)}  `;
				const room = Math.max(10, width - visibleWidth(lead) - visibleWidth(choice) - 3);
				const title = truncateToWidth(idea.title || idea.text, room, "…");
				const left = `${lead}${paint.fg(text, title)}`;
				lines.push(`${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(choice) - 1))}${choice}`);
			}
		}
		section("Delete");
		if (this.#planError)
			lines.push(`    ${paint.fg(love, `Could not tell what deleting would lose: ${this.#planError}`)}`);
		else if (!this.#plan)
			lines.push(
				`    ${paint.fg(iris, spinnerFrame(Date.now()))} ${paint.fg(subtle, "Checking what deleting would lose…")}`,
			);
		else if (this.#plan.choices.length === 0)
			lines.push(`    ${paint.fg(muted, "No local branches or worktrees of its own.")}`);
		else
			for (const choice of this.#plan.choices) {
				const box = this.#ticked.has(choice) ? paint.fg(foam, "[x]") : paint.fg(muted, "[ ]");
				const what = `${choice.kind === "branch" ? "branch" : "worktree"} ${choice.target}`;
				const why = choice.loss
					? paint.fg(gold, ` - ${choice.loss}`)
					: choice.note
						? paint.fg(muted, ` - ${choice.note}`)
						: "";
				lines.push(` ${mark(index++)}  ${box} ${paint.fg(text, what)}${why}`);
			}
		lines.push("", paint.fg(highlightMed, "─".repeat(width)));
		const keys: [string, string][] = [
			["enter", "finish"],
			["↑↓", "move"],
		];
		if (items.some((item) => item.kind !== "outcome")) keys.push(["space", "change"]);
		keys.push(["esc", this.#options.finished ? "skip" : "cancel"]);
		lines.push(keyHints(paint, keys));
		const height = this.#options.height() - 2;
		return lines.slice(0, Math.max(6, height)).map((line) => truncateToWidth(line, width, ""));
	}
}

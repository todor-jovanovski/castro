// The agent's questions on the page: that it asks, while the form is open, and then your answers behind your bar.
import type { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { Answer } from "../../tui/form.ts";
import { answerText } from "../../tui/form-view.ts";
import { cut, type Row, row, run } from "../../tui/ink.ts";
import { ramp } from "../../tui/light.ts";
import { breath } from "../../tui/motion.ts";
import { goneDark, marked, Part, partId, type View } from "./part.ts";
import { answerRows } from "./parts.ts";
import { dataOf } from "./pi-screen.ts";
import { outputOf } from "./step-words.ts";

/** What the ask tool keeps with its result. */
export interface AskDetails {
	/** Your answers, or nothing where you left the form. */
	answers?: Answer[];
}

export class AskPart extends Part {
	readonly #tool: ReturnType<typeof dataOf.tool>;
	readonly #id = partId();

	constructor(component: ToolExecutionComponent) {
		super();
		this.#tool = dataOf.tool(component);
	}

	get isLive(): boolean {
		return this.#tool.isPartial;
	}

	get doing(): string {
		return this.#tool.executionStarted ? "Waiting for you" : "Asking";
	}

	protected key(): string {
		const { isPartial, executionStarted, args } = this.#tool;
		return [isPartial, executionStarted, JSON.stringify(args)?.length].join("|");
	}

	protected rows(view: View): Row[] {
		const { motion, paint } = view;
		const { tones } = paint;
		const { args, isPartial, result } = this.#tool;
		const name = `asked:${this.#id}`;
		const names = (Array.isArray(args?.questions) ? (args.questions as { name?: string; question?: string }[]) : [])
			.map((question) => question?.name ?? question?.question ?? "")
			.filter(Boolean)
			.join(", ");
		if (isPartial) {
			motion.settled(name, true, 1200);
			motion.breathe(80);
			const light = ramp(tones.line, tones.asks)(0.35 + 0.65 * breath(motion.now, 2400));
			const line = marked([run("●", light)], [run("Asks", tones.muted), run(names ? `  ${names}` : "", tones.faint)]);
			return [row(cut(line, view.width - 1))];
		}
		const { answers } = (result?.details ?? {}) as AskDetails;
		const bar = goneDark(view, name, false, tones.asks, tones.accent, 1200);
		if (!answers) {
			const why = result?.isError ? outputOf(result).split("\n")[0] : "left without an answer";
			const line = marked([run("●", tones.line)], [run("Asked", tones.muted), run(`  ${names}  ${why}`, tones.faint)]);
			return [row(cut(line, view.width - 1))];
		}
		return answerRows(
			view,
			answers.map((answer) => ({
				name: answer.name,
				says: answerText(answer),
				notes: answer.notes.map((note) => note.says),
			})),
			bar,
		);
	}
}

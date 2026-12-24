// The agent's ask tool (the spec's "Questions"): when a decision is yours, it asks up to four questions at once, each
// with a few answers to pick from, in a form in place of the message box. You pick with a digit, answer in your own
// words by typing, or add a note to an answer. Where Castro has no terminal of its own but someone can still be asked,
// as over RPC, each question is a dialog of the client's, and where nobody can, the agent is told to choose itself.
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Answer, Question } from "../tui/form.ts";
import { answerText, FormView } from "../tui/form-view.ts";
import type { AskDetails } from "./look/ask-part.ts";
import { highlighted, look } from "./look/look.ts";
import { askWithComponent, roomOverPage } from "./own-overlays.ts";

const MOST_QUESTIONS = 4;
const MOST_OPTIONS = 8;

const askParameters = Type.Object({
	questions: Type.Array(
		Type.Object({
			name: Type.String({ description: "One or two words that name it, as Storage" }),
			question: Type.String({ description: "The question, whole and ending in a question mark" }),
			options: Type.Array(
				Type.Object({
					label: Type.String({ description: "The answer in a few words" }),
					about: Type.Optional(Type.String({ description: "What it means or costs, in a sentence" })),
					recommended: Type.Optional(Type.Boolean({ description: "Whether you would take it; one at most" })),
					sample: Type.Optional(
						Type.String({
							description:
								"What it would look like: a few short lines of code, in a fence with its language, or a sketch",
						}),
					),
				}),
				{ minItems: 2, maxItems: MOST_OPTIONS },
			),
			several: Type.Optional(Type.Boolean({ description: "Whether more than one may be picked" })),
		}),
		{ minItems: 1, maxItems: MOST_QUESTIONS },
	),
});

/** What the agent is told of your answers. */
function answersText(questions: readonly Question[], answers: readonly Answer[]): string {
	return answers
		.map((answer, index) => {
			const { asks } = questions[index] as Question;
			const notes = answer.notes.map((note) => `\n  On "${note.on}" they add: ${note.says}`).join("");
			return `${asks.split("\n")[0]}\n  ${answerText(answer)}${notes}`;
		})
		.join("\n\n");
}

/** Asks each question in a dialog of the client's, where Castro draws none itself. */
async function askInDialogs(
	ctx: ExtensionContext,
	questions: readonly Question[],
	signal: AbortSignal | undefined,
): Promise<Answer[] | undefined> {
	const answers: Answer[] = [];
	const own = "Something else…";
	for (const { name, asks, options } of questions) {
		const label = await ctx.ui.select(asks, [...options.map((option) => option.label), own], { signal });
		if (label === undefined) return undefined;
		const said = label === own ? await ctx.ui.input(asks, "", { signal }) : undefined;
		if (label === own && said === undefined) return undefined;
		answers.push({ name, asks, picked: label === own ? [] : [label], ...(said ? { own: said } : {}), notes: [] });
	}
	return answers;
}

function askInForm(
	ctx: ExtensionContext,
	questions: readonly Question[],
	signal: AbortSignal | undefined,
): Promise<Answer[] | undefined> {
	const asking = questions.map((question) => question.asks.split("\n")[0]).join(" ");
	return askWithComponent(asking, () =>
		ctx.ui.custom<Answer[] | undefined>(
			(tui, _theme, _keybindings, done) => {
				const leave = () => done(undefined);
				signal?.addEventListener("abort", leave, { once: true });
				return new FormView({
					questions,
					paint: () => look().paint,
					isStill: look().isStill,
					requestRender: () => tui.requestRender(),
					height: () => roomOverPage(tui.terminal.rows),
					highlight: highlighted,
					done: (answers) => {
						signal?.removeEventListener("abort", leave);
						done(answers);
					},
				});
			},
			{ blocked: { kind: "question", message: asking } },
		),
	);
}

/** One set of questions at a time, as the agent may call its tools side by side. */
let asking: Promise<unknown> = Promise.resolve();

export function askTool(): ToolDefinition<typeof askParameters, AskDetails> {
	return {
		name: "ask",
		label: "Ask",
		description:
			"Ask the user up to four questions at once, each with a few answers to pick from. They pick one, or several where you allow it, may add a note to it, and can always answer in their own words, so offer no answer such as Other. The call returns once they have answered.",
		promptSnippet: "Ask the user to decide something, with answers to pick from",
		promptGuidelines: [
			"When a decision is the user's to make and the work depends on it, ask with the ask tool rather than in your answer: put questions that belong together in one call, say what each answer means or costs, and mark the one you would take. Do not ask what you can find out yourself, or for permission to go on.",
		],
		parameters: askParameters,
		executionMode: "sequential",
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const questions = params.questions.map(
				({ name, question, options, several }): Question => ({
					name,
					asks: question,
					options,
					...(several ? { several } : {}),
				}),
			);
			if (!ctx.hasUI)
				throw new Error("Nobody can answer in this run. Take what you would recommend, and say so in your answer.");
			const turn = asking.then(() => {
				if (signal?.aborted) return undefined;
				return ctx.mode === "tui" ? askInForm(ctx, questions, signal) : askInDialogs(ctx, questions, signal);
			});
			asking = turn.catch(() => undefined);
			const answers = await turn;
			if (!answers) {
				// Leaving the form stops the turn, as Esc does while the agent works.
				if (!signal?.aborted) ctx.abort();
				throw new Error("The user left the questions without an answer.");
			}
			return { content: [{ type: "text", text: answersText(questions, answers) }], details: { answers } };
		},
	};
}

export function registerAskTool(pi: ExtensionAPI): void {
	pi.registerTool(askTool());
}

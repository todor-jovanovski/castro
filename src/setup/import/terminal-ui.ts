// castro import's own screens, and castro keys' question, drawn in the terminal's scrollback before any session starts.
import { type Component, getTerminalColorMode, ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";
import { readSettings } from "../../settings.ts";
import { standStill } from "../../tui/motion.ts";
import { QuestionView } from "../../tui/question.ts";
import { Paint, tonesOf } from "../../tui/tones.ts";
import { ImportChecklist } from "./checklist.ts";
import type { ImportItem, ImportPlan } from "./model.ts";

/** How long the terminal has to say what its colors are, before it is taken to be dark. */
const COLORS_MS = 200;

interface Screen {
	paint: () => Paint;
	requestRender: () => void;
	height: () => number;
}

/** Shows a component until it calls done, then clears it from the screen. */
function show<T>(build: (screen: Screen, done: (value: T) => void) => Component & { dispose?(): void }): Promise<T> {
	if (!readSettings().settings.look.motion) standStill();
	return new Promise((resolve) => {
		const terminal = new ProcessTerminal();
		const tui = new TuiMainScreen(terminal);
		let paint = new Paint(tonesOf({}), getTerminalColorMode());
		let finished = false;
		const requestRender = () => tui.requestRender();
		const component = build({ paint: () => paint, requestRender, height: () => terminal.rows - 1 }, (value) => {
			if (finished) return;
			finished = true;
			component.dispose?.();
			tui.clear();
			tui.requestRender();
			setTimeout(() => {
				tui.stop();
				resolve(value);
			}, 25);
		});
		tui.setFocus(component);
		tui.start();
		// Drawn once the terminal's colors are known, so it does not change color as it opens.
		void tui
			.queryTerminalColors({ timeoutMs: COLORS_MS })
			.then(
				(colors) => {
					paint = new Paint(tonesOf(colors), getTerminalColorMode());
				},
				() => undefined,
			)
			.then(() => {
				if (finished) return;
				tui.addChild(component);
				tui.requestRender();
			});
	});
}

/** One question with a few answers; undefined when dismissed. */
export async function ask(question: string, answers: { value: string; label: string }[]): Promise<string | undefined> {
	const picked = await show<number | undefined>(
		({ paint, requestRender }, done) =>
			new QuestionView({ asks: question, answers: answers.map(({ label }) => label), paint, requestRender, done }),
	);
	return picked === undefined ? undefined : answers[picked]?.value;
}

/** The checklist; the ticked items, or undefined when cancelled. */
export function chooseImports(plan: ImportPlan): Promise<ImportItem[] | undefined> {
	return show(({ paint, height }, done) => new ImportChecklist(plan, { paint, height, done }));
}

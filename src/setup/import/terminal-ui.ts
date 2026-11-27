// castro import's own screens, drawn with pi's terminal UI and theme before any session starts.
import { join } from "node:path";
import { getSelectListTheme, getSettingsListTheme, initTheme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	ProcessTerminal,
	SelectList,
	Spacer,
	Text,
	TuiMainScreen,
} from "@earendil-works/pi-tui";
import { readJsonObject } from "../json-file.ts";
import { ImportChecklist } from "./checklist.ts";
import type { ImportItem, ImportPlan } from "./model.ts";

/** Uses the theme your Castro settings name, or pi's dark theme. */
export function useCastroTheme(castroAgentDir: string): void {
	const theme = readJsonObject(join(castroAgentDir, "settings.json"))?.theme;
	initTheme(typeof theme === "string" ? theme : "dark");
}

/** Shows a component until it calls done, then clears it from the screen. */
function show<T>(build: (done: (value: T) => void) => Component): Promise<T> {
	return new Promise((resolve) => {
		const tui = new TuiMainScreen(new ProcessTerminal());
		let finished = false;
		const component = build((value) => {
			if (finished) return;
			finished = true;
			tui.clear();
			tui.requestRender();
			setTimeout(() => {
				tui.stop();
				resolve(value);
			}, 25);
		});
		tui.addChild(component);
		tui.setFocus(component);
		tui.start();
	});
}

/** One question with a few answers; undefined when dismissed. */
export function ask(question: string, answers: { value: string; label: string }[]): Promise<string | undefined> {
	return show((done) => {
		const list = new SelectList(answers, answers.length, getSelectListTheme());
		list.onSelect = (item) => done(item.value);
		list.onCancel = () => done(undefined);
		return new Question(question, list);
	});
}

class Question extends Container {
	readonly #list: SelectList;

	constructor(question: string, list: SelectList) {
		super();
		this.#list = list;
		this.addChild(new Text(question, 0, 0));
		this.addChild(new Spacer(1));
		this.addChild(list);
	}

	handleInput(data: string): void {
		this.#list.handleInput(data);
	}
}

/** The checklist; the ticked items, or undefined when cancelled. */
export function chooseImports(plan: ImportPlan): Promise<ImportItem[] | undefined> {
	const rows = (process.stdout.rows || 30) - 12;
	return show((done) => new ImportChecklist(plan, getSettingsListTheme(), rows, done));
}

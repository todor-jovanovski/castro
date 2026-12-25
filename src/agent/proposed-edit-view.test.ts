import { describe, expect, test } from "vitest";
import { plainLines } from "../../test/support/framed.ts";
import { Paint, tonesOf } from "../tui/tones.ts";
import { type EditChoice, ProposedEditView } from "./proposed-edit-view.ts";

const paint = new Paint(tonesOf({}), "truecolor");

/** The dialog of an edit that only adds lines, each one of the edited text, as plain text, with what it was answered. */
function dialog(edited: () => string, { height = 20, width = 100, hasEditor = true } = {}) {
	const choices: EditChoice[] = [];
	let opened = 0;
	const view = new ProposedEditView({
		question: "Edit src/app.ts?",
		edited,
		change: (text) =>
			text
				.split("\n")
				.filter(Boolean)
				.map((line, index) => ({ kind: "+", is: index + 1, text: line })),
		paint: () => paint,
		requestRender: () => {},
		height: () => height,
		openInEditor: hasEditor ? () => opened++ : undefined,
		done: (choice) => choices.push(choice),
	});
	const screen = () => plainLines(view, width).join("\n");
	return { view, choices, screen, opened: () => opened };
}

const UP = "\x1b[A";
const DOWN = "\x1b[B";

describe("a proposed edit", () => {
	test("shows what the edit changes over its answers, and takes enter as accepting it", () => {
		const { view, choices, screen } = dialog(() => "const a = 1;\n");
		expect(screen()).toMatch(/Proposed edit {2}\+1 ─/);
		expect(screen()).toMatch(/\+ +1 {2}const a = 1;/);
		expect(screen()).toMatch(/^Edit src\/app\.ts\?\n❯ 1\. Accept it\n {2}2\. Change it in the editor first\n {2}3\. /m);
		view.handleInput("\r");
		view.handleInput("\r");
		expect(choices).toEqual([{ accept: true }]);
	});

	test("rejects with what you say to the agent, and goes back to the answers on esc", () => {
		const { view, choices, screen } = dialog(() => "x\n");
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput("\r");
		expect(screen()).toContain("❯ 3. What should the agent do instead? (optional)");
		view.handleInput("\x1b");
		expect(screen()).toContain("❯ 3. Reject it");
		expect(choices).toEqual([]);
		view.handleInput("3");
		for (const key of "Use b") view.handleInput(key);
		expect(screen()).toContain("❯ 3. Use b");
		view.handleInput("\r");
		expect(choices).toEqual([{ reject: "Use b" }]);
	});

	test("takes your answer given in the editor, once, leaving what you were typing", () => {
		const { view, choices, screen } = dialog(() => "x\n");
		view.handleInput("n");
		for (const key of "Use") view.handleInput(key);
		view.answer({ accept: true });
		expect(screen()).not.toContain("Use");
		view.answer({ reject: "late" });
		view.handleInput("\r");
		expect(choices).toEqual([{ accept: true }]);
	});

	test("stops the turn on esc", () => {
		const { view, choices } = dialog(() => "x\n");
		view.handleInput("\x1b");
		expect(choices).toEqual([{ stop: true }]);
	});

	test("opens the edit in the editor, and shows it as you change it there", () => {
		let edited = "one\n";
		const { view, opened, screen, choices } = dialog(() => edited);
		view.handleInput("2");
		expect(opened()).toBe(1);
		view.say("Changed in the editor: accepting takes it as it is there", true);
		edited = "two\n";
		expect(screen()).toMatch(/\+ +1 {2}two/);
		expect(screen()).not.toMatch(/\+ +1 {2}one/);
		expect(screen()).toContain("Changed in the editor: accepting takes it as it is there");
		view.handleInput("\r");
		expect(choices).toEqual([{ accept: true }]);
	});

	test("offers no editor where there is none", () => {
		const { view, screen, choices } = dialog(() => "x\n", { hasEditor: false });
		expect(screen()).toMatch(/^❯ 1\. Accept it\n {2}2\. Reject it/m);
		view.handleInput("e");
		view.handleInput("2");
		view.handleInput("\r");
		expect(choices).toEqual([{ reject: "" }]);
	});

	test("scrolls a change longer than it has room for, by its keys and the wheel", () => {
		const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}.`).join("\n");
		const { view, screen } = dialog(() => lines, { height: 16 });
		expect(screen()).toContain("line 1.");
		expect(screen()).toMatch(/↓ 34 more lines/);
		view.handleInput("G");
		expect(screen()).toContain("line 40.");
		expect(screen()).toMatch(/↑ 34 more lines/);
		view.handleInput(UP);
		expect(screen()).toContain("line 40.");
		view.handleMouse({ type: "wheel", wheelDelta: -3 } as Parameters<typeof view.handleMouse>[0]);
		expect(screen()).not.toContain("line 40.");
		expect(screen()).toContain("line 36.");
	});

	test("keeps within its height with a note in a narrow pane", () => {
		const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}.`).join("\n");
		const { view, screen } = dialog(() => lines, { height: 18, width: 44 });
		view.say("Changed in the editor: accepting takes it as it is there", true);
		expect(screen().split("\n").length).toBeLessThanOrEqual(18);
		expect(screen()).toContain("Changed in the editor: accepting takes");
		expect(screen()).toContain("❯ 1. Accept it");
		expect(screen()).toContain("esc stop the turn");
	});

	test("says when the edit changes nothing", () => {
		const { screen } = dialog(() => "");
		expect(screen()).toContain("It changes nothing.");
	});
});

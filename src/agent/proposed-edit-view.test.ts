import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import { Paint, palette } from "../tui/palette.ts";
import { type EditChoice, ProposedEditView } from "./proposed-edit-view.ts";

const paint = new Paint(palette("dark"), "truecolor");

/** A dialog whose diff is one line per line of the edited text, as plain text, with what it was answered. */
function dialog(edited: () => string, height = 20, width = 100) {
	const choices: EditChoice[] = [];
	let opened = 0;
	const view = new ProposedEditView({
		question: "Edit src/app.ts?",
		edited,
		diff: (text) =>
			text
				.split("\n")
				.filter(Boolean)
				.map((line) => `+${line}`),
		paint: () => paint,
		requestRender: () => {},
		height: () => height,
		openInEditor: () => opened++,
		done: (choice) => choices.push(choice),
	});
	const screen = () => view.render(width).map(stripTerminalSequences).join("\n");
	return { view, choices, screen, opened: () => opened };
}

describe("the proposed edit's dialog", () => {
	test("shows what the edit changes, and takes enter as accepting it", () => {
		const { view, choices, screen } = dialog(() => "const a = 1;\n");
		expect(screen()).toContain("Edit src/app.ts?");
		expect(screen()).toContain("+const a = 1;");
		expect(screen()).toContain("enter accept · n reject · e adjust in the editor · esc stop the turn");
		view.handleInput("\r");
		view.handleInput("\r");
		expect(choices).toEqual([{ accept: true }]);
	});

	test("rejects with what you say to the agent, and goes back to the question on esc", () => {
		const { view, choices, screen } = dialog(() => "x\n");
		view.handleInput("n");
		expect(screen()).toContain("What should the agent do instead? (optional)");
		view.handleInput("\x1b");
		expect(choices).toEqual([]);
		view.handleInput("n");
		for (const key of "Use b") view.handleInput(key);
		view.handleInput("\r");
		expect(choices).toEqual([{ reject: "Use b" }]);
	});

	test("takes your answer given in the editor, once, leaving what you were typing", () => {
		const { view, choices, screen } = dialog(() => "x\n");
		view.handleInput("n");
		for (const key of "Use") view.handleInput(key);
		view.answer({ accept: true });
		expect(screen()).not.toContain("What should the agent do instead?");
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
		let edited = "first\n";
		const { view, opened, screen } = dialog(() => edited);
		view.handleInput("e");
		expect(opened()).toBe(1);
		view.say("Changed in the editor: accepting takes it as it is there", true);
		edited = "second\n";
		expect(screen()).toContain("+second");
		expect(screen()).not.toContain("+first");
		expect(screen()).toContain("Changed in the editor: accepting takes it as it is there");
	});

	test("scrolls a diff longer than it has room for", () => {
		const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
		const { view, screen } = dialog(() => lines, 16);
		expect(screen()).toMatch(/\+line 1 /);
		expect(screen()).toContain("1-8 of 40");
		expect(screen()).toContain("↑↓ scroll");
		view.handleInput("G");
		expect(screen()).toContain("+line 40");
		expect(screen()).not.toMatch(/\+line 1 /);
	});

	test("keeps where the diff is scrolled to beside a note, and every key in a narrow pane, within its height", () => {
		const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
		const { view, screen } = dialog(() => lines, 16, 44);
		view.say("Changed in the editor: accepting takes it as it is there", true);
		const shown = screen().split("\n");
		expect(shown.length).toBeLessThanOrEqual(16);
		expect(screen()).toMatch(/1-\d of 40/);
		expect(screen()).toContain("Changed in the editor: accepting takes it");
		expect(screen()).toContain("as it is there");
		for (const key of ["enter accept", "n reject", "e adjust in the editor", "esc stop the turn", "↑↓ scroll"]) {
			expect(screen()).toContain(key);
		}
	});

	test("says when the edit changes nothing", () => {
		const { screen } = dialog(() => "");
		expect(screen()).toContain("It changes nothing.");
	});
});

import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { Paint, palette } from "../tui/palette.ts";
import { type FinishChoices, FinishView } from "./finish-view.ts";
import type { Lesson } from "./lessons.ts";

const paint = new Paint(palette("dark"), "truecolor");

function proposal(id: string): Lesson {
	return {
		id,
		dir: "/p/lessons",
		scope: "project",
		kind: "lesson",
		status: "proposed",
		title: `Title of ${id}`,
		text: `Text of ${id}`,
		why: "",
		added: 0,
		task: "t1",
		replaces: [],
	};
}

function finishView(lessons: Lesson[], height: number, { branch = true } = {}) {
	return new FinishView({
		task: "login",
		askOutcome: false,
		finished: true,
		ideas: [],
		lessons,
		plan: Promise.resolve({
			main: "/repo",
			choices: branch ? [{ kind: "branch" as const, target: "feat/login", ticked: true }] : [],
		}),
		paint: () => paint,
		requestRender: () => {},
		done: () => {},
		height: () => height,
	});
}

describe("finishing a task", () => {
	it("scrolls what does not fit between its header and its keys, which always show", async () => {
		const view = finishView(
			Array.from({ length: 12 }, (_, index) => proposal(`p${index}`)),
			16,
		);
		await new Promise((resolve) => setImmediate(resolve));
		const screen = () => view.render(100).map(stripTerminalSequences);
		let shown = screen();
		expect(shown).toHaveLength(16);
		expect(shown.join("\n")).toContain("Lessons it proposed");
		expect(shown.join("\n")).toMatch(/↓ \d+ more/);
		expect(shown.join("\n")).not.toMatch(/↑ \d+ more/);
		expect(shown.at(-2)).toContain("enter finish");
		for (let step = 0; step < 12; step++) view.handleInput("\x1b[B");
		shown = screen();
		expect(shown).toHaveLength(16);
		expect(shown.join("\n")).toContain("[x] branch feat/login");
		expect(shown.join("\n")).toMatch(/↑ \d+ more/);
		expect(shown.join("\n")).not.toMatch(/↓ \d+ more/);
		expect(shown.at(-2)).toContain("enter finish");
		view.handleInput("\x1b[A");
		shown = screen();
		expect(shown.join("\n")).toMatch(/Title of p11 +‹ later ›/);
		expect(shown.join("\n")).toContain("Text of p11");
		for (let step = 0; step < 12; step++) view.handleInput("\x1b[A");
		shown = screen();
		expect(shown.join("\n")).toContain("Lessons it proposed");
		expect(shown.join("\n")).not.toMatch(/↑ \d+ more/);
		view.dispose();

		// What follows the last item shows as it is selected, though nothing there can be.
		const bare = finishView(
			Array.from({ length: 12 }, (_, index) => proposal(`p${index}`)),
			16,
			{ branch: false },
		);
		await new Promise((resolve) => setImmediate(resolve));
		for (let step = 0; step < 12; step++) bare.handleInput("\x1b[B");
		shown = bare.render(100).map(stripTerminalSequences);
		expect(shown.join("\n")).toContain("No local branches or worktrees of its own.");
		expect(shown.join("\n")).not.toMatch(/↓ \d+ more/);
		bare.dispose();
	});

	it("offers its lesson proposals, each left for later until you choose", async () => {
		let chosen: FinishChoices | undefined;
		const view = new FinishView({
			task: "login",
			askOutcome: false,
			finished: true,
			ideas: [],
			lessons: [proposal("one"), proposal("two")],
			plan: Promise.resolve({ main: "", choices: [] }),
			paint: () => paint,
			requestRender: () => {},
			done: (choices) => {
				chosen = choices;
			},
			height: () => 30,
		});
		await new Promise((resolve) => setImmediate(resolve));
		const screen = () => view.render(100).map(stripTerminalSequences).join("\n");
		expect(screen()).toContain("Lessons it proposed");
		expect(screen()).toMatch(/Title of one +‹ later ›/);
		expect(screen()).toContain("Text of one");
		expect(screen()).not.toContain("Text of two");
		view.handleInput(" ");
		view.handleInput("\x1b[B");
		view.handleInput("\x1b[D");
		expect(screen()).toMatch(/Title of one +‹ accept ›/);
		expect(screen()).toMatch(/Title of two +‹ reject ›/);
		view.handleInput("\r");
		expect(chosen?.lessonFates).toEqual(
			new Map([
				["one", "accept"],
				["two", "reject"],
			]),
		);
		view.dispose();
	});

	it("opens again as you left it, in a plan made again, as after a handoff set it aside", async () => {
		const plan = () =>
			Promise.resolve({
				main: "/repo",
				choices: [
					{ kind: "branch" as const, target: "feat/login", ticked: true },
					{ kind: "worktree" as const, target: "/repo-login", ticked: false, loss: "1 uncommitted change" },
				],
			});
		const options = {
			task: "login",
			askOutcome: false,
			finished: true,
			ideas: [],
			lessons: [proposal("one")],
			paint: () => paint,
			requestRender: () => {},
			done: () => {},
			height: () => 30,
		};
		const first = new FinishView({ ...options, plan: plan() });
		await new Promise((resolve) => setImmediate(resolve));
		first.handleInput(" ");
		first.handleInput("\x1b[B");
		first.handleInput(" ");
		first.handleInput("\x1b[B");
		first.handleInput(" ");
		const state = first.state();
		first.dispose();
		expect(state.ticked).toEqual(["worktree /repo-login"]);

		const again = new FinishView({ ...options, plan: plan(), restore: state });
		await new Promise((resolve) => setImmediate(resolve));
		const screen = again.render(100).map(stripTerminalSequences).join("\n");
		expect(screen).toMatch(/Title of one +‹ accept ›/);
		expect(screen).toContain("[ ] branch feat/login");
		expect(screen).toContain("[x] worktree /repo-login");
		expect(screen).toMatch(/▌ +\[x\] worktree/);
		again.dispose();

		// Set aside before its plan was known, it keeps the plan's own ticks.
		const early = new FinishView({ ...options, plan: new Promise(() => {}) });
		const unknown = early.state();
		early.dispose();
		expect(unknown.ticked).toBeUndefined();
		const fresh = new FinishView({ ...options, plan: plan(), restore: unknown });
		await new Promise((resolve) => setImmediate(resolve));
		expect(fresh.render(100).map(stripTerminalSequences).join("\n")).toContain("[x] branch feat/login");
		fresh.dispose();
	});
});

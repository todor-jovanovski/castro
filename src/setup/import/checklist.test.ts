import { describe, expect, it } from "vitest";
import { plainLines } from "../../../test/support/framed.ts";
import { Paint, tonesOf } from "../../tui/tones.ts";
import { ImportChecklist } from "./checklist.ts";
import type { ImportItem, ImportPlan } from "./model.ts";

const paint = new Paint(tonesOf({}), "truecolor");
const KEYS = { up: "\x1b[A", down: "\x1b[B", space: " ", enter: "\r", escape: "\x1b" };

function plan(count: number): ImportPlan {
	const items = Array.from(
		{ length: count },
		(_unused, index): ImportItem => ({
			id: `item-${index}`,
			source: index < 2 ? "pi" : "claude",
			scope: "you",
			title: `Item ${index}`,
			detail: `What item ${index} does`,
			ticked: index !== 1,
			action: { kind: "copy", from: "a", to: "b" },
		}),
	);
	return {
		items,
		leftOut: [{ source: "pi", scope: "you", what: "Keybindings", why: "castro keys writes them" }],
		logins: [],
	};
}

function checklist(count: number, height = 30) {
	let result: ImportItem[] | undefined | "pending" = "pending";
	const list = new ImportChecklist(plan(count), {
		paint: () => paint,
		height: () => height,
		done: (ticked) => {
			result = ticked;
		},
	});
	return { list, result: () => result, lines: () => plainLines(list, 80) };
}

describe("ImportChecklist", () => {
	it("groups the items, ticked as the plan says, with the selected one's detail and what is left out", () => {
		const lines = checklist(3).lines();
		expect(lines[0]).toMatch(/Import into Castro ─+ 2 of 3 ticked/);
		expect(lines.slice(1, -1)).toEqual([
			"",
			"From pi, for you",
			"❯ ● Item 0",
			"  ○ Item 1",
			"From Claude Code, for you",
			"  ● Item 2",
			"",
			"What item 0 does",
			"",
			"Not imported: Keybindings (castro keys writes them).",
			"",
		]);
		expect(lines.at(-1)).toContain("space ticks  a all  n none  ↵ import  esc cancel");
	});

	it("ticks and unticks, and imports what is ticked", () => {
		const { list, result } = checklist(3);
		list.handleInput(KEYS.down);
		list.handleInput(KEYS.space);
		list.handleInput(KEYS.down);
		list.handleInput(KEYS.space);
		list.handleInput(KEYS.enter);
		expect((result() as ImportItem[]).map((item) => item.id)).toEqual(["item-0", "item-1"]);
	});

	it("ticks all, none, and cancels", () => {
		const { list, result, lines } = checklist(3);
		list.handleInput("a");
		expect(lines()[0]).toContain("3 of 3 ticked");
		list.handleInput("n");
		expect(lines()[0]).toContain("0 of 3 ticked");
		list.handleInput(KEYS.escape);
		expect(result()).toBeUndefined();
	});

	it("scrolls a long list to the selected item", () => {
		const { list, lines } = checklist(30, 16);
		for (let step = 0; step < 15; step++) list.handleInput(KEYS.down);
		expect(lines()).toContain("❯ ● Item 15");
		expect(lines()).not.toContain("  ● Item 0");
		expect(lines().length).toBeLessThanOrEqual(16);
	});
});

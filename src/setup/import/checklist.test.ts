import { describe, expect, it } from "vitest";
import { type ChecklistTheme, ImportChecklist } from "./checklist.ts";
import type { ImportItem, ImportPlan } from "./model.ts";

const plain: ChecklistTheme = {
	label: (text) => text,
	value: (text) => text,
	description: (text) => text,
	cursor: "> ",
	hint: (text) => text,
};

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

function checklist(count: number, maxRows = 20) {
	let result: ImportItem[] | undefined | "pending" = "pending";
	const list = new ImportChecklist(plan(count), plain, maxRows, (ticked) => {
		result = ticked;
	});
	return { list, result: () => result };
}

describe("ImportChecklist", () => {
	it("groups the items, ticked as the plan says, with the selected one's detail and what is left out", () => {
		const { list } = checklist(3);
		expect(list.render(100)).toEqual([
			"Import into Castro: space ticks or unticks, a ticks all, n none, enter imports, esc cancels",
			"",
			"From pi, for you",
			"> [x] Item 0",
			"  [ ] Item 1",
			"From Claude Code, for you",
			"  [x] Item 2",
			"",
			"What item 0 does",
			"",
			"Not imported: Keybindings (castro keys writes them).",
			"",
			"2 of 3 ticked",
		]);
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
		const { list, result } = checklist(3);
		list.handleInput("a");
		expect(list.render(100)).toContain("3 of 3 ticked");
		list.handleInput("n");
		expect(list.render(100)).toContain("0 of 3 ticked");
		list.handleInput(KEYS.escape);
		expect(result()).toBeUndefined();
	});

	it("scrolls a long list around the selected item", () => {
		const { list } = checklist(30, 6);
		for (let step = 0; step < 15; step++) list.handleInput(KEYS.down);
		const lines = list.render(100);
		expect(lines).toContain("> [x] Item 15");
		expect(lines.some((line) => /↑ \d+ more/.test(line))).toBe(true);
		expect(lines.some((line) => /↓ \d+ more/.test(line))).toBe(true);
		expect(lines.filter((line) => line.includes("] Item"))).toHaveLength(6);
	});
});

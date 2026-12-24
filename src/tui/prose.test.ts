import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { columnWidths, MEASURE, Prose, type ProseOptions } from "./prose.ts";
import { Paint, tonesOf } from "./tones.ts";

const paint = new Paint(tonesOf({}), "truecolor");
const lines = (text: string, width: number, more: Partial<ProseOptions> = {}) =>
	new Prose(text, { paint, highlight: (code) => code.split("\n"), ...more }).lines(width).map(stripTerminalSequences);

describe("prose", () => {
	it("is no wider than the eye follows, while code and tables may be", () => {
		const long = "word ".repeat(60).trim();
		expect(Math.max(...lines(long, 200).map(visibleWidth))).toBeLessThanOrEqual(MEASURE);
		const code = `const text = "${"x".repeat(120)}";`;
		expect(lines(`\`\`\`ts\n${code}\n\`\`\``, 200)).toEqual([`  ${code}`]);
	});

	it("draws lists behind dots, their tasks as squares, and what is in them below the words", () => {
		expect(lines("- one\n- two\n  - three\n\n1. first\n2. second", 80)).toEqual([
			"· one",
			"· two",
			"  · three",
			"",
			"1. first",
			"2. second",
		]);
		expect(lines("- [x] done\n- [ ] open", 80)).toEqual(["▪ done", "▫ open"]);
		expect(lines("4) as typed", 80, { isTyped: true })).toEqual(["4) as typed"]);
	});

	it("draws a table without a box, and row by row where there is no room for its columns", () => {
		const table = "| Case | Before |\n| --- | --- |\n| 120 calls | refused |";
		expect(lines(table, 80)).toEqual(["Case        Before", "─────────   ───────", "120 calls   refused"]);
		expect(lines(table, 7).join(" ")).toMatch(/Case 120 calls Before refused/);
	});

	it("goes on from what was drawn as the text grows", () => {
		const prose = new Prose("One", { paint, highlight: (code) => code.split("\n") });
		prose.lines(40);
		prose.setText("One\n\nTwo");
		expect(prose.lines(40).map(stripTerminalSequences)).toEqual(["One", "", "Two"]);
	});
});

describe("a table's columns", () => {
	it("are as wide as they want where they fit, or else share the room, at least a word wide", () => {
		expect(columnWidths([10, 20], [4, 6], 40)).toEqual([10, 20]);
		const shared = columnWidths([10, 100], [8, 12], 60);
		expect(shared.reduce((sum, each) => sum + each)).toBe(60);
		expect(shared[0]).toBeGreaterThanOrEqual(8);
		expect(columnWidths([50, 50], [30, 20], 20)).toEqual([10, 10]);
	});
});

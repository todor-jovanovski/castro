import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import { joinedLines, keyHints, noteLines } from "./frame.ts";
import { Paint, palette } from "./palette.ts";

const paint = new Paint(palette("dark"), "truecolor");
const plain = (lines: string[]) => lines.map(stripTerminalSequences);

const KEYS = [
	["enter", "accept"],
	["n", "reject"],
	["e", "adjust in the editor"],
	["esc", "stop the turn"],
] as const;

describe("an overlay's key hints", () => {
	test("take one line where the width has room for them", () => {
		expect(plain(keyHints(paint, 80, KEYS))).toEqual([
			" enter accept · n reject · e adjust in the editor · esc stop the turn",
		]);
	});

	test("break between keys, never inside one, where it does not", () => {
		const lines = plain(keyHints(paint, 40, KEYS));
		expect(lines).toEqual([" enter accept · n reject", " e adjust in the editor", " esc stop the turn"]);
		for (const line of keyHints(paint, 40, KEYS)) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
	});

	test("end the last line with something on the right, or put it on a line of its own", () => {
		expect(plain(keyHints(paint, 40, [["q", "quit"]], paint.fg(paint.colors.subtle, "3 open")))).toEqual([
			` q quit${" ".repeat(26)}3 open`,
		]);
		expect(plain(keyHints(paint, 26, KEYS.slice(0, 2), "3 open · 1 waiting"))).toEqual([
			" enter accept · n reject",
			"       3 open · 1 waiting",
		]);
	});
});

describe("parts joined on lines", () => {
	test("lead each line, and keep a part wider than the width whole for the caller to cut", () => {
		expect(joinedLines(["a", "a much longer part", "b"], " · ", 10, { lead: "  " })).toEqual([
			"  a",
			"  a much longer part",
			"  b",
		]);
	});
});

describe("an overlay's note", () => {
	test("wraps to the width, up to three lines, cutting the last short beyond them", () => {
		const text = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen";
		expect(plain(noteLines(paint, paint.colors.gold, "Opened it in the editor", 40))).toEqual([
			" Opened it in the editor",
		]);
		const lines = plain(noteLines(paint, paint.colors.gold, text, 20));
		expect(lines).toHaveLength(3);
		expect(lines[0]).toBe(" one two three four");
		expect(lines[2]?.endsWith("…")).toBe(true);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
	});
});

import { parseColor, stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
	cut,
	folded,
	fromText,
	type Line,
	mark,
	raw,
	run,
	sideAt,
	spread,
	textOf,
	toText,
	width,
	words,
	wordsIn,
	wrapped,
} from "./ink.ts";

const red = parseColor("#ff0000");
const texts = (lines: Line[]) => lines.map(textOf);

describe("lines", () => {
	it("read back what is styled already, and say the same again", () => {
		const text = "\x1b[1;38;2;255;0;0mred\x1b[22m still\x1b[0m \x1b]8;;https://a.b\x07link\x1b]8;;\x07\x1b[2K end";
		const line = fromText(text);
		expect(line).toEqual([
			{ t: "red", bold: true, fg: red },
			{ t: " still", fg: red },
			{ t: " " },
			{ t: "link", link: "https://a.b" },
			{ t: " end" },
		]);
		expect(stripTerminalSequences(toText(line, "truecolor"))).toBe("red still link end");
		expect(fromText(toText(line, "truecolor"))).toEqual(line);
	});

	it("are cut with a sign, in the middle of what is styled already too", () => {
		expect(textOf(cut([run("one two three")], 8))).toBe("one two…");
		expect(stripTerminalSequences(textOf(cut([raw("\x1b[31mone two\x1b[39m three")], 6)))).toBe("one t…");
		expect(textOf(cut([run("漢字漢字")], 5))).toBe("漢字…");
	});

	it("put what is at their right end first where there is no room for both", () => {
		expect(textOf(spread([run("left")], [run("right")], 14))).toBe("left     right");
		expect(textOf(spread([run("a long line at the left")], [run("right")], 24))).toBe("a long line at t…  right");
		expect(textOf(spread([run("left")], [run("far too long")], 14))).toBe("left");
	});
});

describe("breaking lines", () => {
	it("breaks between words, with a word of several colors kept whole", () => {
		expect(texts(wrapped([run("see "), run("code", red), run(", then go on")], 9))).toEqual([
			"see code,",
			"then go",
			"on",
		]);
		expect(texts(wrapped([run("abcdefghij kl")], 4))).toEqual(["abcd", "efgh", "ij", "kl"]);
	});

	it("leaves one that fits as it is, with its air", () => {
		expect(texts(wrapped([run("Briefing"), run("  2 tasks")], 40))).toEqual(["Briefing  2 tasks"]);
	});

	it("folds code after a space, a little inside its own indent, without losing a letter", () => {
		const code = "  const windows = limits.windows.filter((window) => window.used > 0.5);";
		const lines = folded([run(code)], 40);
		expect(lines.every((line) => width(line) <= 40)).toBe(true);
		expect(texts(lines)[1]).toMatch(/^ {6}\S/);
		expect(lines.map((line) => textOf(line.filter((one) => !one.mark))).join("")).toBe(code);
	});
});

describe("what a selection takes", () => {
	const beside: Line = [mark("− 12  "), run("was"), run("│", red, { mark: "between" }), mark("+ 12  "), run("is now")];

	it("is the words of the side it began on", () => {
		expect(sideAt(beside, 7)).toBe("was");
		expect(sideAt(beside, 18)).toBe("is");
		expect(wordsIn(beside, "was")).toEqual({ from: 6, to: 9 });
		expect(wordsIn(beside, "is")).toEqual({ from: 16, to: 22 });
	});

	it("is a line's words without the marks beside them, and nothing of one that has only marks", () => {
		expect(wordsIn([mark(" ● "), run("Read"), mark("  "), run("a.ts")], "is")).toEqual({ from: 3, to: 13 });
		expect(wordsIn([mark("│ ")], "is")).toEqual({ from: 0, to: 0 });
	});
});

describe("words", () => {
	it("tells code and strong words apart, closing what is still being written", () => {
		expect(words("Use `now` in **all", red).map(({ t, bold }) => [t, bold])).toEqual([
			["Use ", undefined],
			["now", undefined],
			[" in ", undefined],
			["all", true],
		]);
	});
});

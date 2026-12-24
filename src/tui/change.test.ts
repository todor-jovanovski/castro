import { describe, expect, it } from "vitest";
import { type ChangeLines, changeLines, counted, type DiffLine, pairsOf, parseDiff } from "./change.ts";
import { type Line, textOf } from "./ink.ts";
import { tonesOf } from "./tones.ts";

const tones = tonesOf({});
const DIFF = [
	"  4 const one = 1;",
	"- 5 const two = 2;",
	"- 6 const gone = 0;",
	"+ 5 const two = 22;",
	"  7 const three = 3;",
	"    ...",
	" 40 end();",
	"+40 more();",
].join("\n");

const draw = (diff: DiffLine[], more: Partial<Parameters<typeof changeLines>[1]> = {}): ChangeLines =>
	changeLines(diff, { tones, room: 100, thread: () => tones.line, ...more });
const texts = (lines: Line[]) => lines.map((line) => textOf(line).trimEnd());
/** The parts of a line that lie on a color. */
const lit = (line: Line | undefined) => line?.filter((one) => one.bg).map((one) => one.t);

describe("pi's diff", () => {
	it("has the numbers of lines that stayed before the change, which move by what came and went above them", () => {
		expect(parseDiff(DIFF)).toEqual([
			{ kind: " ", was: 4, is: 4, text: "const one = 1;" },
			{ kind: "-", was: 5, text: "const two = 2;" },
			{ kind: "-", was: 6, text: "const gone = 0;" },
			{ kind: "+", is: 5, text: "const two = 22;" },
			{ kind: " ", was: 7, is: 6, text: "const three = 3;" },
			{ kind: "gap", text: "" },
			{ kind: " ", was: 40, is: 39, text: "end();" },
			{ kind: "+", is: 40, text: "more();" },
		]);
		expect(counted(parseDiff(DIFF))).toEqual({ added: 2, removed: 2 });
	});

	it("keeps empty lines and those that look like a sign", () => {
		expect(parseDiff("+1 \n+2 - item\n 3 ...")).toEqual([
			{ kind: "+", is: 1, text: "" },
			{ kind: "+", is: 2, text: "- item" },
			{ kind: " ", was: 3, is: 5, text: "..." },
		]);
	});
});

describe("a change", () => {
	it("pairs lines with the ones they became by likeness, whatever stands between them", () => {
		const pairs = pairsOf([
			{ kind: "-", was: 1, text: "import { a } from './a';" },
			{ kind: "-", was: 2, text: "const total = sum(values);" },
			{ kind: "+", is: 1, text: "// A comment of its own" },
			{ kind: "+", is: 2, text: "const total = sum(values, start);" },
		]).flat();
		expect(pairs.map(({ was, is }) => [was?.was, is?.is])).toEqual([
			[1, 1],
			[2, 2],
		]);
		expect(pairs[0]?.changed).toBeUndefined();
		expect(pairs[1]?.changed).toEqual({ was: [], is: [{ from: 24, to: 31 }] });
	});

	it("lights the words that changed in a line, with the air between two of them", () => {
		const { lines, isBeside } = draw(
			[
				{ kind: "-", was: 1, text: "seen.filter((call) => bucket(call) === minute);" },
				{ kind: "+", is: 1, text: "seen.filter((call) => now - call < WINDOW);" },
			],
			{ room: 60 },
		);
		expect(isBeside).toBe(false);
		expect(lit(lines[0])).toEqual(["bucket(", ") === minute"]);
		expect(lit(lines[1])).toEqual(["now - ", "< WINDOW"]);
	});

	it("stands beside what was where both fit, and in one column where there is nothing to compare", () => {
		const { lines, isBeside } = draw(parseDiff(DIFF));
		expect(isBeside).toBe(true);
		expect(texts(lines)[1]).toMatch(/^−\s+5 {2}const two = 2; +│ {2}\+\s+5 {2}const two = 22;$/);
		expect(texts(lines)[2]).toMatch(/^−\s+6 {2}const gone = 0; +│$/);
		expect(draw(parseDiff(DIFF), { room: 40 }).isBeside).toBe(false);
		expect(draw([{ kind: "+", is: 1, text: "only" }]).isBeside).toBe(false);
	});

	it("breaks a line that changed rather than cutting it, and says how many lines it leaves out", () => {
		const long = Array.from({ length: 30 }, (_, index) => `word${index}`).join(" ");
		const { lines } = draw([{ kind: "+", is: 1, text: long }], { room: 60 });
		expect(
			lines
				.map((line) => textOf(line.filter((one) => !one.mark)))
				.join("")
				.replace(/\s+/g, " "),
		).toBe(long);
		const many = Array.from({ length: 20 }, (_, index): DiffLine => ({ kind: "+", is: index + 1, text: `${index}` }));
		const shown = draw(many, { most: 5 });
		expect(shown.hidden).toBe(15);
		expect(texts(shown.lines).at(-1)).toContain("15 more lines");
		expect(draw(many, { most: 19 }).hidden).toBe(0);
	});
});

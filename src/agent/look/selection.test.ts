import { TuiAltScreen } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { changeLines, type DiffLine } from "../../tui/change.ts";
import { type Line, mark, run, toText } from "../../tui/ink.ts";
import { tonesOf } from "../../tui/tones.ts";
import { selectionBegins, selectWords } from "./selection.ts";

const tones = tonesOf({});
let page: (Line | undefined)[] = [];

beforeAll(() => selectWords((row) => page[row]));

/** What is copied of some lines, selected from one place to another. */
function copied(lines: (Line | string)[], from: [row: number, col: number], to: [row: number, col: number]) {
	page = lines.map((line) => (typeof line === "string" ? undefined : line));
	selectionBegins(page[from[0]], from[1]);
	const selection = { start: { row: from[0], col: from[1] }, end: { row: to[0], col: to[1] } };
	const screen = Object.create(TuiAltScreen.prototype, {
		previousScreen: { value: lines.map((line) => (typeof line === "string" ? line : toText(line, "truecolor"))) },
		getSelectionBounds: { value: () => selection },
	}) as { getActiveSelectionText(): string | undefined };
	return screen.getActiveSelectionText();
}

describe("a selection", () => {
	it("takes the words of lines, and not the marks beside them", () => {
		const lines = [
			[mark(" ● "), run("Read "), run("src/limit.ts")],
			[mark(" │ "), mark("  1  "), run("const one = 1;")],
			[mark(" │ "), mark("  2  "), run("const two = 2;")],
		];
		expect(copied(lines, [0, 0], [2, 40])).toBe("Read src/limit.ts\nconst one = 1;\nconst two = 2;");
		expect(copied(lines, [1, 14], [2, 12])).toBe("one = 1;\nconst");
	});

	it("stays on the side of a change it began on", () => {
		const diff: DiffLine[] = [
			{ kind: "-", was: 1, text: "const a = 1;" },
			{ kind: "+", is: 1, text: "const a = 10;" },
			{ kind: " ", was: 2, is: 2, text: "use(a);" },
		];
		const { lines, isBeside } = changeLines(diff, { tones, room: 90, thread: () => tones.line });
		expect(isBeside).toBe(true);
		expect(copied(lines, [0, 23], [1, 60])).toBe("const a = 10;\nuse(a);");
		expect(copied(lines, [0, 2], [1, 60])).toBe("const a = 1;\nuse(a);");
	});

	it("takes all of what Castro does not draw", () => {
		expect(copied(["as an extension", "draws it"], [0, 3], [1, 4])).toBe("an extension\ndraws");
	});
});

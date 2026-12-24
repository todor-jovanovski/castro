import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { plainLines } from "../../test/support/framed.ts";
import { type KeyHint, Sheet, type SheetLine } from "./hollow.ts";
import { Paint, tonesOf } from "./tones.ts";

const paint = new Paint(tonesOf({}), "truecolor");
const KEYS: KeyHint[] = [
	["↵", "work on it"],
	["n", "new"],
	["esc", "close"],
];

function drawn(wide: number, said = "", lines: SheetLine[] = ["one"], most = 20) {
	const sheet = new Sheet();
	const render = (width: number) => sheet.draw(paint, width, { title: "Tasks", keys: KEYS, said, most }, () => lines);
	const all = plainLines({ render }, wide);
	expect(render(wide).every((line) => visibleWidth(line) === wide)).toBe(true);
	return { sheet, lines: all, text: all.join("\n") };
}

describe("a sheet", () => {
	it("says its keys and what it has to say whole at any width, at its edge where they fit", () => {
		for (let wide = 24; wide < 90; wide++) {
			const { text } = drawn(wide, "Deleted tide-tables");
			for (const words of ["↵ work on it", "n new", "esc close", "Deleted tide-tables"]) expect(text).toContain(words);
		}
		expect(drawn(80, "Deleted it").lines.at(-1)).toMatch(/↵ work on it {2}n new {2}esc close ─+ Deleted it/);
		expect(drawn(80).lines).toHaveLength(3);
	});

	it("takes no more rows than it may, its keys always among them", () => {
		const { lines, text } = drawn(26, "", Array.from({ length: 40 }, String), 12);
		expect(lines).toHaveLength(12);
		expect(text).toContain("esc close");
	});

	it("goes to a line with a click, opens it with a second, and moves with the wheel", () => {
		const did: string[] = [];
		const { sheet } = drawn(60, "", ["", { text: "a task", go: () => did.push("went") }]);
		const event = (more: Partial<TuiMouseEvent>) => ({ button: "left", x: 4, y: 2, ...more }) as TuiMouseEvent;
		const press = (key: string) => did.push(key);
		sheet.handleMouse(event({ type: "click", clickCount: 1 }), press);
		sheet.handleMouse(event({ type: "click", clickCount: 2 }), press);
		expect(did).toEqual(["went", "went", "\r"]);
		expect(sheet.handleMouse(event({ type: "click", y: 1 }), press)).toBeUndefined();
		sheet.handleMouse(event({ type: "wheel", wheelDelta: -2 }), press);
		expect(did.slice(3)).toEqual(["\x1b[A", "\x1b[A"]);
	});
});

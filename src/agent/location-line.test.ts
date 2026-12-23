import { describe, expect, it } from "vitest";
import {
	currentLine,
	describeLocation,
	displayPath,
	type EditorLocation,
	nextLocationLine,
	statusText,
	trailingLocationLine,
} from "./location-line.ts";

const cwd = "/Users/you/projects/shop";
const home = "/Users/you";
const at: EditorLocation = { path: `${cwd}/src/editor/rpc.ts`, line: 120, column: 5, errors: 0 };

describe("displayPath", () => {
	it("is relative to the session's folder, under ~ outside it, and absolute elsewhere", () => {
		expect(displayPath(`${cwd}/src/a.ts`, cwd, home)).toBe("src/a.ts");
		expect(displayPath(`${home}/notes/b.md`, cwd, home)).toBe("~/notes/b.md");
		expect(displayPath("/etc/hosts", cwd, home)).toBe("/etc/hosts");
		expect(displayPath(`${cwd}-other/c.ts`, cwd, home)).toBe("~/projects/shop-other/c.ts");
	});
});

describe("the location line", () => {
	it("names the file, line and column, the word under the cursor and the errors", () => {
		expect(describeLocation({ ...at, word: "EditorConnection", errors: 2 }, cwd, home)).toBe(
			'src/editor/rpc.ts:120:5 on "EditorConnection", 2 errors',
		);
		expect(describeLocation({ ...at, errors: 1 }, cwd, home)).toBe("src/editor/rpc.ts:120:5, 1 error");
	});

	it("names a selection's lines, or quotes it within one line, in place of the word", () => {
		expect(describeLocation({ ...at, word: "x", selection: { from: 118, to: 130 } }, cwd, home)).toBe(
			"src/editor/rpc.ts:120:5, lines 118-130 selected",
		);
		expect(describeLocation({ ...at, selection: { from: 120, to: 120 } }, cwd, home)).toBe(
			"src/editor/rpc.ts:120:5, line 120 selected",
		);
		expect(describeLocation({ ...at, selection: { from: 120, to: 120, text: 'say("hi")' } }, cwd, home)).toBe(
			'src/editor/rpc.ts:120:5, selected "say(\\"hi\\")"',
		);
	});

	it("names what has no lines, such as a picture, by its path alone", () => {
		const picture = { path: `${cwd}/logo.png`, errors: 0 };
		expect(describeLocation(picture, cwd, home)).toBe("logo.png");
		expect(statusText({ attached: true, location: picture }, false, cwd, home)).toBe("editor: logo.png");
	});

	it("says there is nothing to share while unfocused, with no editor, or with no file open", () => {
		expect(currentLine({ attached: true, location: at }, true, cwd, home)).toBe("Editor: not shared");
		expect(currentLine(undefined, false, cwd, home)).toBe("Editor: closed");
		expect(currentLine({ attached: false }, false, cwd, home)).toBe("Editor: closed");
		expect(currentLine({ attached: true }, false, cwd, home)).toBe("Editor: no file open");
		expect(currentLine({ attached: true, location: at }, false, cwd, home)).toBe("Editor: src/editor/rpc.ts:120:5");
	});

	it("is added only when it changed, and says there is nothing to share only right after a location", () => {
		const here = "Editor: src/a.ts:1:1";
		expect(nextLocationLine(here, undefined)).toBe(here);
		expect(nextLocationLine(here, here)).toBeUndefined();
		expect(nextLocationLine("Editor: src/a.ts:2:1", here)).toBe("Editor: src/a.ts:2:1");
		expect(nextLocationLine("Editor: closed", undefined)).toBeUndefined();
		expect(nextLocationLine("Editor: closed", here)).toBe("Editor: closed");
		expect(nextLocationLine("Editor: not shared", "Editor: closed")).toBeUndefined();
		expect(nextLocationLine(here, "Editor: not shared")).toBe(here);
	});

	it("is found at the end of a message, and only there", () => {
		expect(trailingLocationLine("Fix this\n\nEditor: src/a.ts:1:1")).toBe("Editor: src/a.ts:1:1");
		expect(trailingLocationLine("Editor: src/a.ts:1:1")).toBeUndefined();
		expect(trailingLocationLine("a\n\nEditor: src/a.ts:1:1\nmore")).toBeUndefined();
	});
});

describe("the status line", () => {
	it("shows the location your next message would carry, or that you are unfocused", () => {
		expect(statusText({ attached: true, location: at }, false, cwd, home)).toBe("editor: src/editor/rpc.ts:120");
		expect(
			statusText({ attached: true, location: { ...at, selection: { from: 118, to: 130 } } }, false, cwd, home),
		).toBe("editor: src/editor/rpc.ts:118-130");
		expect(statusText({ attached: true, location: at }, true, cwd, home)).toBe("editor: unfocused");
		expect(statusText({ attached: false }, false, cwd, home)).toBeUndefined();
		expect(statusText(undefined, false, cwd, home)).toBeUndefined();
	});
});

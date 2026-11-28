import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kindOf, parseFileArgument } from "./open.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "castro-open-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("parseFileArgument", () => {
	it("takes a file, with a line and a column, relative to the folder it runs in", () => {
		expect(parseFileArgument("src/a.ts", dir)).toEqual({ path: join(dir, "src", "a.ts") });
		expect(parseFileArgument("src/a.ts:12", dir)).toEqual({ path: join(dir, "src", "a.ts"), line: 12 });
		expect(parseFileArgument("/abs/a.ts:12:5", dir)).toEqual({ path: "/abs/a.ts", line: 12, column: 5 });
	});

	it("takes a file whose name ends like a location as it is", () => {
		writeFileSync(join(dir, "notes:12"), "");
		expect(parseFileArgument("notes:12", dir)).toEqual({ path: join(dir, "notes:12") });
	});

	it("leaves out a line or column that is not a positive number", () => {
		expect(parseFileArgument("a.ts:0", dir)).toEqual({ path: join(dir, "a.ts") });
		expect(parseFileArgument("a.ts:3:0", dir)).toEqual({ path: join(dir, "a.ts"), line: 3 });
	});
});

describe("kindOf", () => {
	it("tells folders, text, files not there yet, and others such as images apart", () => {
		mkdirSync(join(dir, "folder"));
		writeFileSync(join(dir, "text.md"), "# Title\n");
		writeFileSync(join(dir, "empty"), "");
		writeFileSync(join(dir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]));
		expect(kindOf(join(dir, "folder"))).toBe("folder");
		expect(kindOf(join(dir, "text.md"))).toBe("text");
		expect(kindOf(join(dir, "empty"))).toBe("text");
		expect(kindOf(join(dir, "missing.ts"))).toBe("text");
		expect(kindOf(join(dir, "image.png"))).toBe("other");
	});
});

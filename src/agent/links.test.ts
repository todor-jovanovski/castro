import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	castroUrl,
	findReferences,
	linkerFor,
	linkMarkdown,
	linkShownText,
	linkTerminalLine,
	PathResolver,
	retargetFileLinks,
} from "./links.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "castro-links-")));
const cwd = join(root, "shop");
const home = join(root, "home");
mkdirSync(join(cwd, "src", "editor"), { recursive: true });
mkdirSync(join(home, "notes"), { recursive: true });
for (const file of ["src/editor/rpc.ts", "src/app.ts", "README.md", "src/my file.ts"])
	writeFileSync(join(cwd, file), "");
writeFileSync(join(home, "notes", "todo.md"), "");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const link = linkerFor(new PathResolver(home), () => [cwd]);
const url = (path: string, line?: number, column?: number) => castroUrl(join(cwd, path), line, column);

describe("findReferences", () => {
	it("reads the ways a reference gives its line and column", () => {
		const text = "see a/b.ts:12, a/b.ts:12:5, a/b.ts:12-20, a/b.ts#L7, a/b.ts#L7C3, a/b.ts(9,4) and a/b.ts.";
		expect(findReferences(text).map(({ path, line, column }) => [path, line, column])).toEqual([
			["a/b.ts", 12, undefined],
			["a/b.ts", 12, 5],
			["a/b.ts", 12, undefined],
			["a/b.ts", 7, undefined],
			["a/b.ts", 7, 3],
			["a/b.ts", 9, 4],
			["a/b.ts", undefined, undefined],
		]);
	});

	it("takes no plain word, and nothing inside a web address", () => {
		expect(findReferences("error at line 3")).toEqual([]);
		expect(findReferences("https://example.com/a/b.ts")).toEqual([]);
	});
});

describe("castroUrl", () => {
	it("is the file: URL under Castro's scheme, with the line and column as a fragment", () => {
		expect(castroUrl("/a b/c.ts", 12, 5)).toBe("castro:///a%20b/c.ts#L12C5");
		expect(castroUrl("/a/c.ts")).toBe("castro:///a/c.ts");
	});
});

describe("linkMarkdown", () => {
	it("links references to files that exist, in prose and alone in inline code", () => {
		expect(linkMarkdown("Fix src/editor/rpc.ts:120:5 and `src/app.ts:3`, not src/gone.ts:1.", link)).toBe(
			`Fix [src/editor/rpc.ts:120:5](<${url("src/editor/rpc.ts", 120, 5)}>) and [\`src/app.ts:3\`](<${url("src/app.ts", 3)}>), not src/gone.ts:1.`,
		);
		expect(linkMarkdown("See README.md.", link)).toBe(`See [README.md](<${url("README.md")}>).`);
		expect(linkMarkdown("Your ~/notes/todo.md", link)).toBe(
			`Your [~/notes/todo.md](<${castroUrl(join(home, "notes", "todo.md"))}>)`,
		);
	});

	it("leaves fenced code, links, web addresses and code that is more than a reference as they are", () => {
		const markdown = [
			"```ts",
			"import x from 'src/app.ts';",
			"```",
			"[the app](src/app.ts) at https://example.com/src/app.ts, `cat src/app.ts`",
		].join("\n");
		expect(linkMarkdown(markdown, link)).toBe(markdown);
	});

	it("makes file:// links castro: links", () => {
		const file = join(cwd, "src", "app.ts");
		expect(linkMarkdown(`[app](file://${file}) and file://${file}`, link)).toBe(
			`[app](castro://${file}) and [file://${file}](<castro://${file}>)`,
		);
	});
});

describe("lines a terminal shows", () => {
	it("get their references linked, keeping their colours", () => {
		const line = "\x1b[31msrc/app.ts:3: error\x1b[39m in src/gone.ts:1";
		expect(linkTerminalLine(line, link)).toBe(
			`\x1b[31m\x1b]8;;${url("src/app.ts", 3)}\x1b\\src/app.ts:3\x1b]8;;\x1b\\: error\x1b[39m in src/gone.ts:1`,
		);
	});

	it("keep the links they have, made castro: links at a line", () => {
		const header = "\x1b[1mread\x1b[22m \x1b]8;;file:///a/b.ts\x1b\\b.ts\x1b]8;;\x1b\\";
		expect(retargetFileLinks(header, { line: 40 })).toBe(
			"\x1b[1mread\x1b[22m \x1b]8;;castro:///a/b.ts#L40\x1b\\b.ts\x1b]8;;\x1b\\",
		);
		expect(linkTerminalLine(header, link)).toBe(header);
	});

	it("link a text they show, as a header shows the folder a search ran in", () => {
		expect(linkShownText("\x1b[1mgrep\x1b[22m /x/ in \x1b[2msrc\x1b[22m", "src", "castro:///s/src")).toBe(
			"\x1b[1mgrep\x1b[22m /x/ in \x1b[2m\x1b]8;;castro:///s/src\x1b\\src\x1b]8;;\x1b\\\x1b[22m",
		);
	});
});

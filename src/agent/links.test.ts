import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCapabilities, parseColor, resetCapabilitiesCache, setCapabilities } from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../tui/ink.ts";
import { castroUrl, findReferences, type LinkWriter, linked, linkerFor, linkMarkdown, PathResolver } from "./links.ts";
import { hyperlinkWriter } from "./markdown.ts";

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
/** Writes links as Markdown links, which reads more easily in the expectations than OSC 8. */
const write: LinkWriter = (text, address) => `[${text}](${address})`;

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

	it("reads folders and files whose names begin with a dot", () => {
		const text =
			"In ~/.castro/logs/castro.log, .github/workflows/ci.yml:12, ./.build/a.png and src/.env, not .... or a...";
		expect(findReferences(text).map(({ path, line }) => [path, line])).toEqual([
			["~/.castro/logs/castro.log", undefined],
			[".github/workflows/ci.yml", 12],
			["./.build/a.png", undefined],
			["src/.env", undefined],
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
		expect(linkMarkdown("Fix src/editor/rpc.ts:120:5 and `src/app.ts:3`, not src/gone.ts:1.", link, write)).toBe(
			`Fix [src/editor/rpc.ts:120:5](${url("src/editor/rpc.ts", 120, 5)}) and [\`src/app.ts:3\`](${url("src/app.ts", 3)}), not src/gone.ts:1.`,
		);
		expect(linkMarkdown("See README.md.", link, write)).toBe(`See [README.md](${url("README.md")}).`);
		expect(linkMarkdown("Your ~/notes/todo.md", link, write)).toBe(
			`Your [~/notes/todo.md](${castroUrl(join(home, "notes", "todo.md"))})`,
		);
	});

	it("links nothing an editor cannot show, such as /dev/null", () => {
		expect(linkMarkdown("It writes to /dev/null.", link, write)).toBe("It writes to /dev/null.");
	});

	it("leaves fenced code, web links, web addresses and code that is more than a reference as they are", () => {
		const markdown = [
			"```ts",
			"import x from 'src/app.ts';",
			"```",
			"[the app](https://example.com) at https://example.com/src/app.ts, `cat src/app.ts`, [gone](src/gone.ts)",
		].join("\n");
		expect(linkMarkdown(markdown, link, write)).toBe(markdown);
	});

	it("makes links to paths of files that exist castro: links", () => {
		expect(linkMarkdown("[the app](src/app.ts:3) and [rpc](<src/editor/rpc.ts>)", link, write)).toBe(
			`[the app](${url("src/app.ts", 3)}) and [rpc](${url("src/editor/rpc.ts")})`,
		);
	});

	it("makes file:// links castro: links", () => {
		const file = join(cwd, "src", "app.ts");
		expect(linkMarkdown(`[app](file://${file}) and <file://${file}> and file://${file}`, link, write)).toBe(
			`[app](castro://${file}) and [file://${file}](castro://${file}) and [file://${file}](castro://${file})`,
		);
	});

	it("writes the links as BEL-ended OSC 8 hyperlinks, styled by the theme when there is one", () => {
		const theme = { fg: (_: string, text: string) => `<${text}>` };
		const writeStyled = hyperlinkWriter(theme as unknown as Parameters<typeof hyperlinkWriter>[0]);
		expect(writeStyled("a.ts", "castro:///a.ts")).toBe("\x1b]8;;castro:///a.ts\x07<a.ts>\x1b]8;;\x07");
		expect(hyperlinkWriter(undefined)("a.ts", "castro:///a.ts")).toBe("\x1b]8;;castro:///a.ts\x07a.ts\x1b]8;;\x07");
	});
});

describe("lines of the page", () => {
	const red = parseColor("#ff0000");
	beforeAll(() => setCapabilities({ ...getCapabilities(), hyperlinks: true }));
	afterAll(() => resetCapabilitiesCache());

	it("get their references linked, keeping their colors", () => {
		const line = linked([run("src/app.ts:3: error", red), run(" in src/gone.ts:1")], link);
		expect(line).toEqual([
			{ t: "src/app.ts:3", fg: red, link: url("src/app.ts", 3) },
			{ t: ": error", fg: red },
			{ t: " in src/gone.ts:1", fg: undefined },
		]);
	});

	it("keep the links they have", () => {
		const line = [run("src/app.ts", red, { link: "https://example.com" })];
		expect(linked(line, link)).toEqual(line);
	});
});

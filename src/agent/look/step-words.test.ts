import { describe, expect, it } from "vitest";
import { BACKGROUND_MOVED, BACKGROUND_STARTED } from "../../history/entries.ts";
import type { ToolData, ToolResult } from "./pi-screen.ts";
import { commandOutput, outcomeOf, shownCommand, shownPath, statusOf, wordsOf } from "./step-words.ts";

const result = (text: string, more: Partial<ToolResult> = {}): ToolResult => ({
	content: [{ type: "text", text }],
	...more,
});

function said(toolName: string, args: Record<string, unknown>, output = "", more: Partial<ToolResult> = {}) {
	const tool = { toolName, args, cwd: "/p/shop", isPartial: false, result: result(output, more) };
	const { did, target, within = [], figure } = wordsOf(tool as ToolData);
	return [did, target, ...within.map(({ name }) => `in ${name}`), figure].filter(Boolean).join(" | ");
}

describe("what came of a command", () => {
	it("is what a test run, a build or a linter says of itself", () => {
		const summaries: [string, string][] = [
			["a\n Test Files  2 passed (2)\n      Tests  9 passed (9)\n   Duration  1s", "9 passed"],
			["Tests:       1 failed, 41 passed, 42 total\nTime: 3 s", "1 failed, 41 passed, 42 total"],
			["  4 passing (1.2s)\n\nnpm notice", "4 passing"],
			["==== 3 passed, 1 warning in 0.12s ====", "3 passed, 1 warning in 0.12s"],
			["test result: ok. 12 passed; 0 failed; 0 ignored", "12 passed; 0 failed"],
			["src/a.ts(1,2): error TS1\nFound 3 errors in 2 files.", "Found 3 errors"],
		];
		for (const [output, outcome] of summaries) expect(outcomeOf(output)).toBe(outcome);
	});

	it("is else its one line, or how many there are", () => {
		expect(outcomeOf("v26.15.1\n")).toBe("v26.15.1");
		expect(outcomeOf("a\nb\n\nc")).toBe("3 lines");
		expect(outcomeOf("\n")).toBeUndefined();
	});

	it("tells how a failed one ended, without the line pi adds, and where all of a cut one is", () => {
		const failed = result("boom\n\nCommand exited with code 3", { isError: true });
		expect(commandOutput(failed, true)).toEqual({ text: "boom", figure: "exit 3" });
		expect(commandOutput(result("Command aborted", { isError: true }), true).figure).toBe("stopped");
		expect(commandOutput(result("(no output)"), true)).toEqual({ text: "", figure: undefined });
		const cut = result("tail\n\n[Showing lines 5-9 of 9. Full output: /tmp/o.log]", {
			details: { fullOutputPath: "/tmp/o.log" },
		});
		expect(commandOutput(cut, true)).toEqual({ text: "tail", figure: "tail", log: "/tmp/o.log" });
	});

	it("names the command it goes on as in the background", () => {
		const started = result(`${BACKGROUND_STARTED}bg1; its end will reach you as a message.\nFull output: /tmp/o.log`);
		expect(commandOutput(started, true)).toEqual({ text: "", figure: "in the background as bg1" });
		const moved = result(`${BACKGROUND_MOVED}bg12, where it runs on; its end will reach you as a message.`);
		expect(commandOutput(moved, true)).toEqual({ text: "", figure: "moved to the background as bg12" });
	});
});

describe("what a step is called", () => {
	it("leaves out the step into the folder the session is in, and shows paths from there", () => {
		expect(shownCommand("cd /p/shop && npm test", "/p/shop")).toBe("npm test");
		expect(shownCommand("cd /p/other && npm test", "/p/shop")).toBe("cd /p/other && npm test");
		expect(shownPath("/p/shop/src/a.ts", "/p/shop", "/h")).toBe("src/a.ts");
		expect(shownPath("/h/notes.md", "/p/shop", "/h")).toBe("~/notes.md");
		expect(shownPath("/etc/hosts", "/p/shop", "/h")).toBe("/etc/hosts");
	});

	it("names what pi's and Castro's tools did, to what, and what came of it", () => {
		expect(said("read", { path: "src/a.ts", offset: 5, limit: 3 }, "a\nb\nc")).toBe("Read | src/a.ts:5-7 | 3 lines");
		expect(said("grep", { pattern: "seen", path: "src" }, "src/a.ts:3: seen\nsrc/a.ts-4- x")).toBe(
			"Searched for | seen | in src | 1 match",
		);
		expect(said("find", { pattern: "*.ts" }, "No files found matching pattern")).toBe("Looked for | *.ts | 0 files");
		expect(said("diagnostics", { paths: ["a.ts"] }, "", { details: { files: [{ diagnostics: [] }] } })).toBe(
			"Checked | a.ts | no errors",
		);
		expect(said("task", { action: "update", plan: "- [x] it", line: "Did it" })).toBe("Updated the task | plan, line");
	});

	it("is a status in a word or a few, never with the command, path or words it is about", () => {
		const status = (toolName: string, args: Record<string, unknown>) =>
			statusOf({ toolName, args, cwd: "/p/shop", isPartial: true } as ToolData);
		expect(status("bash", { command: "npm test" })).toBe("Running a command");
		expect(status("read", { path: "src/a.ts" })).toBe("Reading");
		expect(status("grep", { pattern: "seen" })).toBe("Searching");
		expect(status("usages", { symbol: "seen" })).toBe("Finding the usages");
		expect(status("task", { action: "update", plan: "- [x] it" })).toBe("Updating the task");
		expect(status("debug", { action: "list" })).toBe("Debugging");
		expect(status("web_search", { query: "tides" })).toBe("Working");
	});

	it("calls a tool it does not know by its own name, with the argument that says most", () => {
		expect(said("web_search", { count: 3, query: "tides" })).toBe("web_search | “tides”");
		expect(said("ping", { host: "a", times: 2 })).toBe("ping | host=a times=2");
	});
});

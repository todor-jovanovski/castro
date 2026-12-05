import { describe, expect, it } from "vitest";
import { parseFrontMatter, writeFrontMatter } from "./front-matter.ts";
import {
	changedSections,
	parseState,
	progressOf,
	renderStateFile,
	renderStateForAgent,
	withSections,
} from "./task-state.ts";

describe("the header atop tasks and ideas", () => {
	it("reads back what it writes, lists as JSON and text that would read as something else quoted", () => {
		const text = writeFrontMatter(
			{ id: "3f9a1c2e", status: "open", branches: ["fix/a", "feat/b"], empty: [], note: "[not a list]", idea: "" },
			"# x\n",
		);
		expect(text).toBe(
			'---\nid: 3f9a1c2e\nstatus: open\nbranches: ["fix/a","feat/b"]\nnote: "[not a list]"\n---\n# x\n',
		);
		expect(parseFrontMatter(text)).toEqual({
			header: { id: "3f9a1c2e", status: "open", branches: ["fix/a", "feat/b"], note: "[not a list]" },
			body: "# x\n",
		});
	});

	it("leaves a file without a header as its body, and skips lines it does not understand", () => {
		expect(parseFrontMatter("# Just text\n")).toEqual({ header: {}, body: "# Just text\n" });
		expect(parseFrontMatter("---\nstatus: done\nnot a pair\n---\nbody").header).toEqual({ status: "done" });
	});
});

describe("a task's state", () => {
	const file = `# restart-command

Some words above the sections.

## Goal

Make /restart keep the flags castro was started with.

## Plan

- [x] Read restart.ts
- [ ] Pass the flags on
* [X] Test it

## Decisions

- An environment variable, since execve keeps it.

## Open questions

## Key files

- src/agent/restart.ts

## Notes of mine

Keep this.
`;

	it("reads each section, keeps the ones you add, and counts the plan's ticked steps", () => {
		const state = parseState(file);
		expect(state.sections).toEqual({
			goal: "Make /restart keep the flags castro was started with.",
			plan: "- [x] Read restart.ts\n- [ ] Pass the flags on\n* [X] Test it",
			decisions: "- An environment variable, since execve keeps it.",
			files: "- src/agent/restart.ts",
		});
		expect(state.preface).toBe("Some words above the sections.");
		expect(state.extra).toEqual([{ heading: "Notes of mine", text: "Keep this." }]);
		expect(progressOf(state)).toEqual({ done: 2, total: 3 });
	});

	it("writes every section of its own for you to write in, and reads back the same", () => {
		const state = parseState(file);
		const written = renderStateFile("restart-command", state);
		expect(written).toContain("## Open questions\n\n## Key files");
		expect(parseState(written)).toEqual(state);
	});

	it("shows the agent only the sections with something in them", () => {
		const shown = renderStateForAgent(parseState(file));
		expect(shown).not.toContain("Open questions");
		expect(shown).toContain("## Goal\nMake /restart");
		expect(shown).toContain("## Notes of mine\nKeep this.");
	});

	it("replaces whole sections, clears one written empty, and tells which changed", () => {
		const before = parseState(file);
		const after = withSections(before, { plan: "- [x] All of it\n", files: "", questions: "Which shell?" });
		expect(after.sections.plan).toBe("- [x] All of it");
		expect(after.sections.files).toBeUndefined();
		expect(changedSections(before, after)).toEqual(["Plan", "Open questions", "Key files"]);
		expect(changedSections(before, before)).toEqual([]);
	});
});

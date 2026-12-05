// What tasks add to every request's cached prefix: the task and idea tools' definitions, their lines among the system
// prompt's rules, and the session's memory with a task state at its cap. The Phase 2 plan keeps it to a few percent of
// the handoff threshold, so tasks neither slow the agent nor bloat its context.
import { describe, expect, it } from "vitest";
import { estimateTokens, parseState, STATE_TOKEN_CAP } from "../tasks/task-state.ts";
import type { Task } from "../tasks/tasks.ts";
import { memoryText } from "./task-session.ts";
import { ideaTool, taskTool } from "./task-tools.ts";

/** The handoff threshold's default, from the spec's "Context renewal". */
const HANDOFF_THRESHOLD = 300_000;
/** "A few percent" of it. */
const BUDGET = HANDOFF_THRESHOLD * 0.03;

function definitionTokens(): number {
	return [taskTool(), ideaTool()].reduce(
		(sum, tool) =>
			sum +
			estimateTokens(
				JSON.stringify({ name: tool.name, description: tool.description, input_schema: tool.parameters }) +
					(tool.promptSnippet ?? "") +
					(tool.promptGuidelines ?? []).join("\n"),
			),
		0,
	);
}

/** A task whose state is as large as its cap lets it be. */
function fullTask(): Task {
	const step = "- [x] A step of the plan, written as the agent writes them, with what it touched\n";
	let plan = "";
	while (estimateTokens(plan + step) < STATE_TOKEN_CAP - 40) plan += step;
	return {
		name: "restart-command",
		project: "/p",
		id: "t1",
		status: "open",
		created: 0,
		worked: 0,
		branches: ["fix/restart-keeps-flags"],
		ideas: [],
		sessions: [],
		fresh: [],
		state: parseState(`## Goal\nMake /restart keep the flags castro started with.\n## Plan\n${plan}`),
	};
}

describe("what tasks add to the system prompt", () => {
	it("keeps the tools' definitions lean", () => {
		expect(definitionTokens()).toBeLessThan(1200);
	});

	it("stays within a few percent of the handoff threshold, with a task state at its cap", () => {
		const memory = memoryText(fullTask(), true, 12);
		expect(estimateTokens(memory)).toBeLessThan(STATE_TOKEN_CAP + 150);
		expect(definitionTokens() + estimateTokens(memory)).toBeLessThan(BUDGET);
	});

	it("says only that a session has no task yet, and how many ideas wait", () => {
		expect(memoryText(undefined, false, 0)).toBe("This session has no task yet.");
		expect(memoryText(undefined, false, 1)).toBe(
			"This session has no task yet.\n\nThe project has 1 open idea; the idea tool lists them.",
		);
	});
});

// What tasks, briefings, lessons and history add to every request's cached prefix: the task, idea, lesson and history
// tools' definitions, their lines among the system prompt's rules, and the session's memory with a briefing, a lessons
// index and a task state each at its cap. The Phase 2 plan keeps it to a few percent of the handoff threshold, so neither slows the
// agent nor bloats its context.
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { BRIEFING_TOKEN_CAP } from "../history/briefing.ts";
import { INDEX_TOKEN_CAP, type Lesson, lessonIndex } from "../tasks/lessons.ts";
import { estimateTokens, parseState, STATE_TOKEN_CAP } from "../tasks/task-state.ts";
import type { Task } from "../tasks/tasks.ts";
import { askTool } from "./ask-tool.ts";
import { historyTool } from "./history-tool.ts";
import { lessonTool } from "./lesson-tool.ts";
import { memoryText } from "./task-session.ts";
import { ideaTool, taskTool } from "./task-tools.ts";

/** The handoff threshold's default, from the spec's "Context renewal". */
const HANDOFF_THRESHOLD = 300_000;
/** "A few percent" of it. */
const BUDGET = HANDOFF_THRESHOLD * 0.03;

type Defined = Pick<ToolDefinition, "name" | "description" | "parameters" | "promptSnippet" | "promptGuidelines">;

function definitionTokens(tools: readonly Defined[] = [taskTool(), ideaTool(), lessonTool(), historyTool()]): number {
	return tools.reduce(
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

/** More accepted lessons than the index holds, each with a title as long as titles run. */
function manyLessons(): Lesson[] {
	return Array.from({ length: 80 }, (_, index) => ({
		id: `a-lesson-of-the-project-${index}`,
		dir: "/p/lessons",
		scope: "project" as const,
		kind: "lesson" as const,
		status: "accepted" as const,
		title: `A gotcha this project taught, written as one line the agent can act on, number ${index} of them all`,
		text: "",
		why: "",
		added: index,
		accepted: index,
		replaces: [],
	}));
}

describe("what tasks, briefings, lessons and history add to the system prompt", () => {
	it("keeps the tools' definitions lean", () => {
		expect(definitionTokens()).toBeLessThan(1800);
		expect(definitionTokens([askTool()])).toBeLessThan(600);
	});

	it("stays within a few percent of the handoff threshold, with a briefing, lessons and a task state at their caps", () => {
		const briefing = "A line of the briefing, as long as its lines run, naming a task or a session\n".repeat(
			Math.floor((BRIEFING_TOKEN_CAP * 4) / 77),
		);
		expect(estimateTokens(briefing)).toBeGreaterThan(BRIEFING_TOKEN_CAP - 30);
		const lessons = lessonIndex(manyLessons());
		expect(lessons.left).toBeGreaterThan(0);
		expect(estimateTokens(lessons.text)).toBeGreaterThan(INDEX_TOKEN_CAP - 60);
		expect(estimateTokens(lessons.text)).toBeLessThanOrEqual(INDEX_TOKEN_CAP);
		const memory = memoryText({ task: fullTask(), fresh: true, ideas: 12, briefing, lessons: lessons.text });
		expect(estimateTokens(memory)).toBeLessThan(BRIEFING_TOKEN_CAP + INDEX_TOKEN_CAP + STATE_TOKEN_CAP + 150);
		expect(definitionTokens() + estimateTokens(memory)).toBeLessThan(BUDGET);
	});

	it("says only that a session has no task yet, and how many ideas wait", () => {
		expect(memoryText({ fresh: false, ideas: 0 })).toBe("This session has no task yet.");
		expect(memoryText({ fresh: false, ideas: 1 })).toBe(
			"This session has no task yet.\n\nThe project has 1 open idea; the idea tool lists them.",
		);
	});

	it("leaves the ideas to a briefing, which says how many wait itself, and puts the lessons before the task", () => {
		expect(memoryText({ fresh: false, ideas: 1, briefing: "Briefing on the project shop" })).toBe(
			"Briefing on the project shop\n\nThis session has no task yet.",
		);
		expect(memoryText({ fresh: false, ideas: 0, briefing: "Briefing", lessons: "Lessons learned" })).toBe(
			"Briefing\n\nLessons learned\n\nThis session has no task yet.",
		);
	});
});

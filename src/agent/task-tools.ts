// The agent's task and idea tools (the spec's "Tasks and sessions" and "Ideas"). The agent creates a task as soon as a
// session's work has a goal and an end, keeps its task state current one whole section at a time, beside its other
// tool calls rather than as steps of their own, and finishes it when its goal is met; it adds an idea when you ask it
// to, and reads one only when it is used. Their definitions sit in the cached system prompt, so they are kept short.
import { homedir } from "node:os";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { ensureProjectDir } from "../editor/workspace.ts";
import { addIdea, findIdea, generalIdeasDir, ideasDir, openIdeas } from "../tasks/ideas.ts";
import { HEADINGS, renderStateForAgent, type SectionName, STATE_TOKEN_CAP, stateTokens } from "../tasks/task-state.ts";
import { goal, isStale, openTasks, progress, readTask, type Task, taskNameProblem } from "../tasks/tasks.ts";
import { type SectionChanges, taskSession } from "./task-session.ts";

const SECTION_PARAMETERS: SectionName[] = ["goal", "plan", "decisions", "questions", "files"];

const taskParameters = Type.Object({
	action: Type.Unsafe<"create" | "switch" | "update" | "finish" | "list">({
		type: "string",
		enum: ["create", "switch", "update", "finish", "list"],
	}),
	name: Type.Optional(Type.String({ description: "create, switch: the task's short name, as fix-login" })),
	goal: Type.Optional(Type.String({ description: "One line" })),
	plan: Type.Optional(Type.String({ description: "A Markdown checklist of steps, - [ ] and - [x]" })),
	decisions: Type.Optional(Type.String({ description: "Each decision with why" })),
	questions: Type.Optional(Type.String({ description: "Open questions" })),
	files: Type.Optional(Type.String({ description: "Key files" })),
	idea: Type.Optional(Type.String({ description: "create: the id of an open idea the task takes up" })),
	outcome: Type.Optional(Type.String({ description: "finish: one line, as Merged as #30" })),
	line: Type.Optional(
		Type.String({ description: "This session's line for later briefings: what it has done, as Fixed the flaky test" }),
	),
});

const ideaParameters = Type.Object({
	action: Type.Unsafe<"add" | "list" | "read">({ type: "string", enum: ["add", "list", "read"] }),
	title: Type.Optional(Type.String({ description: "add: a short title" })),
	text: Type.Optional(Type.String({ description: "add: the idea as the user gave it" })),
	id: Type.Optional(Type.String({ description: "read: the idea's id" })),
});

function text(content: string) {
	return { content: [{ type: "text" as const, text: content }], details: undefined };
}

function sectionsOf(params: Partial<Record<SectionName, string>>): SectionChanges {
	const changes: SectionChanges = {};
	for (const name of SECTION_PARAMETERS) if (params[name] !== undefined) changes[name] = params[name];
	return changes;
}

/** A task as the list shows it: its name, goal and progress, with what else matters. */
function taskLine(task: Task, current: string | undefined, now: number): string {
	const { done, total } = progress(task);
	const bits = [
		task.id === current ? "this session's" : "",
		total > 0 ? `${done}/${total}` : "",
		task.branches.length > 0 ? task.branches.join(", ") : "",
		isStale(task, now) ? "stale" : "",
	].filter(Boolean);
	return `${task.name}${bits.length > 0 ? ` (${bits.join(", ")})` : ""}: ${goal(task) || "no goal yet"}`;
}

export function taskTool(): ToolDefinition<typeof taskParameters> {
	return {
		name: "task",
		label: "Task",
		description:
			"The session's task: one piece of work with a goal and an end, whose task state (goal, plan, decisions with why, open questions, key files) carries across its sessions. create: a new task, which becomes the session's. switch: make an open task the session's. update: replace whole sections of its state; an empty text clears one. finish: once its goal is met. list: the project's open tasks. line goes with any action, with or without a task.",
		promptSnippet: "Create, switch to, update and finish the session's task, whose state carries across sessions",
		promptGuidelines: [
			"Create a task with the task tool as soon as the session's work has a goal and an end, such as a feature, a bugfix or an investigation, and say so in one line; research and planning stay without one until they turn into work. When the project has open ideas, list them first, and take up one the task builds.",
			"Keep the task state current with the task tool beside your other tool calls, never as a step of its own: tick plan steps as you finish them, and add decisions with why and open questions as they come.",
			"Keep this session's line current the same way, with or without a task, once the session has done something.",
			"Finish the task with the task tool once its goal is met, as when its pull request merges or the user says it is done, and say so in one line.",
		],
		parameters: taskParameters,
		renderCall: (args, theme) =>
			new Text(
				`${theme.fg("toolTitle", theme.bold("task"))} ${theme.fg("accent", args.action ?? "")}${args.name ? ` ${args.name}` : ""}${theme.fg("muted", sectionNames(args))}`,
				0,
				0,
			),
		async execute(_toolCallId, params) {
			const session = taskSession;
			switch (params.action) {
				case "list": {
					const project = session.project;
					const tasks = project ? openTasks(project) : [];
					const current = session.current()?.id;
					const now = Date.now();
					return text(
						tasks.length === 0
							? "The project has no open tasks."
							: tasks.map((task) => taskLine(task, current, now)).join("\n"),
					);
				}
				case "create": {
					if (!params.name) throw new Error("create needs the task's name");
					const task = await session.create(params.name, sectionsOf(params), params.idea);
					const branch = task.branches[0];
					return text(
						`Created the task ${task.name}, now this session's task${branch ? `, on ${branch}` : ""}${task.ideas.length > 0 ? `, taking up the idea ${task.ideas.join(", ")}` : ""}.`,
					);
				}
				case "switch": {
					if (!params.name) throw new Error("switch needs the task's name");
					const problem = taskNameProblem(params.name);
					if (problem) throw new Error(problem);
					const project = session.project;
					const found = project ? readTask(project, params.name) : undefined;
					if (!found) throw new Error(`There is no task ${params.name}; list shows the open ones`);
					const task = await session.switchTo(found, "agent");
					return text(
						`This session's task is now ${task.name}. Its task state:\n\n${renderStateForAgent(task.state) || "(empty)"}`,
					);
				}
				case "update": {
					// The session's line lives in this call, in the session's file, which the session index reads.
					const kept = params.line ? " Kept this session's line." : "";
					const changes = sectionsOf(params);
					const names = Object.keys(changes) as SectionName[];
					if (names.length === 0) {
						if (kept) return text(kept.trim());
						throw new Error("update needs at least one section to write, or this session's line");
					}
					const task = await session.update(changes);
					const { done, total } = progress(task);
					return text(
						`Updated ${names.map((name) => HEADINGS[name]).join(", ")}${total > 0 ? `; plan ${done}/${total}` : ""}; about ${stateTokens(task.state)} of ${STATE_TOKEN_CAP} tokens.${kept}`,
					);
				}
				case "finish": {
					if (!params.outcome) throw new Error("finish needs the outcome, in one line");
					const task = await session.finish(params.outcome);
					session.finishedByAgent = task;
					return text(`Finished the task ${task.name}; the session has no task now.`);
				}
			}
		},
	};
}

function sectionNames(args: Partial<Record<SectionName | "line", string>>): string {
	const names = [...SECTION_PARAMETERS, "line" as const].filter((name) => args[name] !== undefined);
	return names.length > 0 ? ` ${names.join(", ")}` : "";
}

export function ideaTool(): ToolDefinition<typeof ideaParameters> {
	return {
		name: "idea",
		label: "Idea",
		description:
			"Ideas: what the user might do, written down as it came to them and kept apart from tasks. add: note one the user asked you to. list: the open ideas, the project's and the general ones, by id and title. read: one idea's whole text. Only the user marks an idea done or deletes it; you may suggest either.",
		promptSnippet: "Add, list and read the user's ideas",
		promptGuidelines: [
			"Add an idea with the idea tool only when the user asks you to, one each; read one only when it is used, as when the user names one or your work bears on it.",
		],
		parameters: ideaParameters,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const project = taskSession.project;
			switch (params.action) {
				case "list": {
					const ideas = openIdeas(project);
					return text(
						ideas.length === 0
							? "There are no open ideas."
							: ideas.map((idea) => `${idea.id}: ${idea.title || idea.text.split("\n")[0]}`).join("\n"),
					);
				}
				case "read": {
					if (!params.id) throw new Error("read needs the idea's id; list shows them");
					const idea = findIdea(project, params.id);
					if (!idea) throw new Error(`There is no idea ${params.id}; list shows the open ones`);
					const taken = idea.tasks.length > 0 ? `, taken up by ${idea.tasks.join(", ")}` : "";
					return text(`${idea.title}\n(${idea.status}${taken})\n\n${idea.text}`.trim());
				}
				case "add": {
					if (!params.title && !params.text) throw new Error("add needs the idea's title or text");
					const workspace = taskSession.workspace;
					const dir = workspace ? ideasDir(ensureProjectDir(workspace)) : generalIdeasDir(homedir());
					const idea = await addIdea(dir, !workspace, {
						title: params.title ?? "",
						text: params.text ?? "",
						session: ctx.sessionManager.getSessionId(),
					});
					return text(`Added the idea ${idea.id}.`);
				}
			}
		},
	};
}

export function registerTaskTools(pi: ExtensionAPI): void {
	pi.registerTool(taskTool());
	pi.registerTool(ideaTool());
}

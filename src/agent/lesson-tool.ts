// The agent's lesson tool (the spec's "Who writes memory"): it proposes lessons, short tips that keep agents from
// repeating a mistake or getting stuck, for every project or this one, and preferences, how you like agents to work, as
// exact edits of a CLAUDE.md or AGENTS.md outside the repository, each waiting for your review in /lessons without
// holding the run, rarely: one lesson a session at most, and a few proposals waiting at a time; it
// reads a lesson's full text when its line in the index bears on the work, and lists what the index leaves out and the
// proposals waiting, so two sessions do not propose the same. Its definition sits in the cached system prompt, so it is
// kept short.
import { homedir } from "node:os";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { ensureProjectDir } from "../editor/workspace.ts";
import {
	allLessons,
	changeProblem,
	findLesson,
	type Lesson,
	type LessonScope,
	lessonStores,
	type PreferenceChange,
	preferenceFile,
	proposeLesson,
} from "../tasks/lessons.ts";
import { homePath } from "../tui/home-path.ts";
import { lessonQueue, lessonSession } from "./lesson-session.ts";
import { taskSession } from "./task-session.ts";

const lessonParameters = Type.Object({
	action: Type.Unsafe<"propose" | "read" | "list">({ type: "string", enum: ["propose", "read", "list"] }),
	title: Type.Optional(
		Type.String({
			description: "propose: the tip in one line, for the index every session loads; a preference's change",
		}),
	),
	text: Type.Optional(Type.String({ description: "propose: what the title leaves out, a few sentences at most" })),
	why: Type.Optional(Type.String({ description: "propose: what happened that taught it, in a sentence" })),
	scope: Type.Optional(
		Type.Unsafe<LessonScope>({
			type: "string",
			enum: ["general", "project"],
			description:
				"propose: general, the default, holds in every project; project only here, where docs cannot hold it",
		}),
	),
	replaces: Type.Optional(
		Type.Array(Type.String(), { description: "propose: ids of accepted lessons it merges or updates" }),
	),
	file: Type.Optional(Type.String({ description: "propose a preference: the CLAUDE.md or AGENTS.md it changes" })),
	old: Type.Optional(
		Type.String({ description: "preference: text that occurs in the file once; none adds at its end" }),
	),
	new: Type.Optional(Type.String({ description: "preference: what replaces it" })),
	id: Type.Optional(Type.String({ description: "read: the lesson's id" })),
});

function text(content: string) {
	return { content: [{ type: "text" as const, text: content }], details: undefined };
}

function listed(lessons: readonly Lesson[]): string {
	return lessons
		.map((lesson) => {
			const target = lesson.change ? ` (a preference for ${homePath(lesson.change.file)})` : "";
			return `- ${lesson.id}: ${lesson.title}${target}`;
		})
		.join("\n");
}

/** A lesson as the agent reads it: its title and status, its text or change, why, and what it replaces. */
function readOut(lesson: Lesson): string {
	const status = lesson.status === "proposed" ? "proposed, waiting for the user's review" : lesson.status;
	const parts = [`${lesson.title}\n(${lesson.kind === "preference" ? `a preference, ${status}` : status})`];
	if (lesson.text) parts.push(lesson.text);
	if (lesson.change) {
		parts.push(`File: ${lesson.change.file}`);
		if (lesson.change.old) parts.push(`Replacing:\n${lesson.change.old}`);
		parts.push(`${lesson.change.old ? "With" : "Adding at its end"}:\n${lesson.change.new}`);
	}
	if (lesson.why) parts.push(`Why: ${lesson.why}`);
	if (lesson.replaces.length > 0) parts.push(`Replaces: ${lesson.replaces.join(", ")}`);
	return parts.join("\n\n");
}

/** A preference's change, from what the agent gave, checked against the file as it is now. */
function preferenceChange(params: { file?: string; old?: string; new?: string }, cwd: string): PreferenceChange {
	const allowed = lessonSession.preferenceFiles();
	const given = params.file ?? "";
	const file = preferenceFile(given, allowed, cwd, homedir());
	if (!file)
		throw new Error(
			`${given} is not a file a preference may change. Those are the CLAUDE.md and AGENTS.md files this session loaded from outside the repository, and the global one: ${allowed.map((path) => homePath(path)).join(", ")}. Inside the repository, edit the project's docs yourself.`,
		);
	if (!params.new?.trim()) throw new Error("A preference needs new: the text its change writes");
	const change = { file, old: params.old ?? "", new: params.new };
	const problem = changeProblem(change);
	if (problem) throw new Error(`Nothing was proposed: ${problem}. Give old as it is in the file now.`);
	return change;
}

export function lessonTool(): ToolDefinition<typeof lessonParameters> {
	return {
		name: "lesson",
		label: "Lesson",
		description:
			"Lessons: short tips that keep agents from repeating a mistake or getting stuck, which no fix or doc removes; the user reviews each proposal in /lessons, and only accepted ones load. propose: a lesson, or with file, old and new instead of text, a preference: how the user likes agents to work, as an exact edit of a CLAUDE.md or AGENTS.md loaded from outside the repository. read: a lesson's whole text. list: accepted lessons the index leaves out, and proposals waiting.",
		promptSnippet: "Propose lessons and preferences for the user's review, and read lessons",
		promptGuidelines: [
			"Propose a lesson with the lesson tool only when the user corrected you on something you should have known, or you lost real time to something that would catch an agent again; most sessions propose none, and one at most, said in one line. Fix a bug rather than learn it, or tell the user when the fix is large; how the project works goes in its docs; how the user likes work done is a preference.",
			"Read a lesson's full text with the lesson tool when its line bears on your work.",
		],
		parameters: lessonParameters,
		renderCall: (args, theme) =>
			new Text(
				`${theme.fg("toolTitle", theme.bold("lesson"))} ${theme.fg("accent", args.action ?? "")}${args.file ? theme.fg("muted", ` preference for ${homePath(args.file)}`) : ""}${args.title ? ` ${args.title}` : ""}${args.id ? ` ${args.id}` : ""}`,
				0,
				0,
			),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const workspace = taskSession.workspace;
			if (!workspace) throw new Error("The session has not started");
			const stores = lessonStores(workspace.projectDir);
			switch (params.action) {
				case "read": {
					if (!params.id) throw new Error("read needs the lesson's id, as the index names it");
					const lesson = findLesson(stores, params.id);
					if (!lesson) throw new Error(`There is no lesson ${params.id}; list shows those the index leaves out`);
					return text(readOut(lesson));
				}
				case "list": {
					const lessons = allLessons(stores);
					const indexed = new Set(lessonSession.index.ids);
					const left = lessons.filter(
						(lesson) => lesson.status === "accepted" && lesson.kind === "lesson" && !indexed.has(lesson.id),
					);
					const waiting = lessons.filter((lesson) => lesson.status === "proposed");
					const parts = [
						left.length > 0 ? `Accepted lessons this session's index leaves out:\n${listed(left)}` : "",
						waiting.length > 0 ? `Proposals waiting for the user's review:\n${listed(waiting)}` : "",
					].filter(Boolean);
					return text(
						parts.length > 0
							? parts.join("\n\n")
							: "This session's index holds every accepted lesson, and no proposals wait.",
					);
				}
				case "propose": {
					const change = params.file ? preferenceChange(params, ctx.cwd) : undefined;
					if (!change && !params.text?.trim())
						throw new Error("A lesson needs its text; a preference needs file, old and new");
					const lesson = await proposeLesson(lessonStores(ensureProjectDir(workspace)), {
						title: params.title ?? "",
						text: change ? "" : params.text,
						why: params.why,
						scope: params.scope,
						session: ctx.sessionManager.getSessionId(),
						task: taskSession.current()?.id,
						replaces: params.replaces,
						change,
					});
					lessonQueue.refresh();
					const what = change
						? `the preference ${lesson.id}`
						: `the lesson ${lesson.id} for ${lesson.scope === "general" ? "every project" : "this project"}`;
					return text(`Proposed ${what}, which waits for the user's review in /lessons.`);
				}
			}
		},
	};
}

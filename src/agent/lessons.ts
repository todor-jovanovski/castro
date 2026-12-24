// Lessons in the agent (the spec's "Memory" and "Who writes memory"): the lesson tool, /lessons, which reviews the
// proposals waiting and tidies the accepted lessons, and what each session starts with, its index of them, which the
// memory section holds (src/agent/memory.ts).
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { projectLabel } from "../editor/workspace.ts";
import { log } from "../log.ts";
import { LessonView } from "../tasks/lesson-view.ts";
import {
	acceptLesson,
	allLessons,
	changeLesson,
	changePreview,
	type Lesson,
	type LessonStores,
	lessonFile,
	lessonIndex,
	lessonStores,
	mergeLessons,
	moveLesson,
	rejectLesson,
} from "../tasks/lessons.ts";
import type { ActionDone } from "../tasks/task-view.ts";
import { findTask } from "../tasks/tasks.ts";
import { homePath } from "../tui/home-path.ts";
import { lessonQueue, lessonSession } from "./lesson-session.ts";
import { lessonTool } from "./lesson-tool.ts";
import { openInWorkspaceEditor } from "./open-in-editor.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay, watchFolder } from "./own-overlays.ts";
import { taskSession } from "./task-session.ts";

function lessonActions(ctx: ExtensionContext, stores: LessonStores, after: { run?: () => Promise<void> }) {
	const said = (text: string): ActionDone => {
		log("lessons", text);
		lessonQueue.refresh();
		return { said: text };
	};
	const edit = (lesson: Lesson) => {
		after.run = async () => {
			const opened = await openInWorkspaceEditor(ctx.cwd, lessonFile(lesson));
			if (opened) ctx.ui.notify(opened, "info");
		};
	};
	return {
		accept: async (lesson: Lesson): Promise<ActionDone> => said(await acceptLesson(stores, lesson)),
		reject: async (lesson: Lesson): Promise<ActionDone> => {
			await rejectLesson(lesson);
			return said(`Rejected "${lesson.title}"`);
		},
		edit: async (lesson: Lesson): Promise<ActionDone> => {
			edit(lesson);
			return { close: true };
		},
		retire: async (lesson: Lesson): Promise<ActionDone> => {
			await changeLesson(lesson, (current) => ({ ...current, status: "retired" }));
			return said(`Retired "${lesson.title}"; a shows the retired ones`);
		},
		restore: async (lesson: Lesson): Promise<ActionDone> => {
			await changeLesson(lesson, (current) => ({ ...current, status: "accepted" }));
			return said(`Restored "${lesson.title}"`);
		},
		move: async (lesson: Lesson): Promise<ActionDone> => {
			const moved = await moveLesson(stores, lesson);
			return said(`"${lesson.title}" is ${moved.scope === "general" ? "for every project" : "for this project only"}`);
		},
		merge: async (lessons: Lesson[]): Promise<ActionDone> => {
			const merged = await mergeLessons(stores, lessons);
			log("lessons", `merged ${lessons.map((lesson) => lesson.id).join(", ")} into ${merged.id}`);
			edit(merged);
			return { close: true };
		},
	};
}

async function showLessons(ctx: ExtensionCommandContext, project: string): Promise<void> {
	const stores = lessonStores(project);
	const after: { run?: () => Promise<void> } = {};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, done) =>
				rising(
					tui,
					new LessonView({
						source: {
							lessons: () => allLessons(stores),
							watch: (changed) => {
								const stops = [watchFolder(stores.general, changed), watchFolder(stores.project, changed)];
								return () => {
									for (const stop of stops) stop();
								};
							},
							taskName: (id) => findTask(project, id)?.name,
							preview: (change) => changePreview(change),
							shortPath: (path) => homePath(path),
						},
						actions: lessonActions(ctx, stores, after),
						project: projectLabel(project),
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						close: () => done(),
						height: () => sheetHeight(tui.terminal.rows, 14),
					}),
				),
			SHEET,
		),
	);
	lessonQueue.refresh();
	await after.run?.().catch((error: Error) => ctx.ui.notify(error.message, "error"));
}

export function lessonsInterface(pi: ExtensionAPI): void {
	pi.registerTool(lessonTool());

	// After the session's task is chosen (src/agent/tasks.ts), which knows the session's project.
	pi.on("session_start", () => {
		lessonSession.start(taskSession.project);
	});

	pi.on("session_shutdown", () => {
		lessonSession.stop();
	});

	pi.on("before_agent_start", (event) => {
		lessonSession.loaded = event.systemPromptOptions.contextFiles.map((file) => file.path);
	});

	pi.registerCommand("lessons", {
		description: "Review the lessons and preferences the agent proposed, and tidy the lessons",
		handler: async (_args, ctx) => {
			const project = taskSession.project;
			if (!project) return;
			if (ctx.mode === "tui") {
				await showLessons(ctx, project);
				return;
			}
			const lessons = allLessons(lessonStores(project));
			const waiting = lessons.filter((lesson) => lesson.status === "proposed").length;
			const index = lessonIndex(lessons).text || "No accepted lessons.";
			ctx.ui.notify(
				`${waiting} ${waiting === 1 ? "proposal waits" : "proposals wait"} for review.\n\n${index}`,
				"info",
			);
		},
	});
}

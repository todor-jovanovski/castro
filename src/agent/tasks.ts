// Tasks and ideas in the agent (the spec's "Tasks and sessions" and "Ideas"): castro --task, the session's task in the
// system prompt, the agent's task and idea tools, /task and /idea, the finishing dialog, and the messages that bring
// the agent a task's state, what changed of it elsewhere, or a branch switch made elsewhere in its checkout.
import { homedir } from "node:os";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { ensureProjectDir, projectLabel } from "../editor/workspace.ts";
import type { AfterRunQuestion } from "../handoffs/after-run.ts";
import { quitsForGood } from "../herdr/agent-reporting.ts";
import { HerdrApi } from "../herdr/api.ts";
import { log } from "../log.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { type FinishChoices, type FinishState, FinishView } from "../tasks/finish-view.ts";
import { applyFinishing, type FinishingPlan, finishingPlan, removeAfterQuit } from "../tasks/finishing.ts";
import { IdeaView } from "../tasks/idea-view.ts";
import {
	addIdea,
	changeIdea,
	deleteIdea,
	generalIdeasDir,
	type Idea,
	ideaFile,
	ideasDir,
	listIdeas,
	splitIdea,
} from "../tasks/ideas.ts";
import { acceptLesson, allLessons, type Lesson, lessonStores, rejectLesson } from "../tasks/lessons.ts";
import { type ActionDone, TaskView } from "../tasks/task-view.ts";
import { listTasks, type Task, taskFile, tasksDir } from "../tasks/tasks.ts";
import { askAfterRun } from "./handoff.ts";
import { lessonQueue } from "./lesson-session.ts";
import { openInWorkspaceEditor } from "./open-in-editor.ts";
import { OVERLAY, overlayHeight, paintOf, showOwnOverlay, watchFolder } from "./own-overlays.ts";
import {
	BRANCH_MESSAGE,
	finishTask,
	reopenTask,
	TASK_MESSAGE,
	type TaskMessageDetails,
	takenIdeas,
	taskSession,
} from "./task-session.ts";
import { registerTaskTools } from "./task-tools.ts";

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part: { type?: string; text?: string }) => (part.type === "text" && part.text ? [part.text] : []))
		.join("");
}

/** The lesson proposals of a task still waiting for review, general and its project's, which finishing it offers. */
function waitingProposals(task: Task): Lesson[] {
	return allLessons(lessonStores(task.project)).filter(
		(lesson) => lesson.status === "proposed" && lesson.task === task.id,
	);
}

/** The main checkout of a task's project, from which git is asked when it finishes. */
function mainCheckoutOf(task: Task): string | undefined {
	const workspace = taskSession.workspace;
	return workspace && workspace.projectDir === task.project && workspace.git ? workspace.mainCheckout : undefined;
}

/** The herdr this agent runs in, for removing a worktree as a workspace of its own. */
function herdrHere(): { api: HerdrApi; bin: string } | undefined {
	const socket = process.env.HERDR_SOCKET_PATH;
	const bin = process.env.HERDR_BIN_PATH;
	return process.env.HERDR_ENV === "1" && socket && bin ? { api: new HerdrApi(socket, 5000), bin } : undefined;
}

/**
 * The finishing dialog of a task the agent finished, as a question after the run: asked once the run's handoffs are
 * decided, since it needs no model, and asked again as you left it in the continued session of a handoff that sets it
 * aside.
 */
function finishingQuestion(task: Task, restore?: FinishState): AfterRunQuestion<ExtensionContext> {
	return {
		ask: async (ctx, signal) => {
			if (signal.aborted) return finishingQuestion(task, restore);
			try {
				const aside = await finishWithDialog(ctx, task, { byAgent: true, signal, restore });
				return aside && finishingQuestion(task, aside);
			} catch (error) {
				ctx.ui.notify((error as Error).message, "error");
				return undefined;
			}
		},
	};
}

interface FinishOptions {
	byAgent: boolean;
	/** Sets the dialog aside, as a handoff does, which then resolves with what you chose so far. */
	signal?: AbortSignal;
	/** What you chose before a handoff set the dialog aside. */
	restore?: FinishState;
}

/**
 * Finishes a task with its dialog: its outcome when you finish it yourself, its ideas' fates, its lesson proposals'
 * review, and what to delete. A task the agent finished is finished already, so Esc skips the rest; one you finish
 * stays open on Esc. Set aside by the signal, it does nothing and resolves with what you chose so far.
 */
async function finishWithDialog(
	ctx: ExtensionContext,
	task: Task,
	{ byAgent, signal, restore }: FinishOptions,
): Promise<FinishState | undefined> {
	const ideas = takenIdeas(task);
	const lessons = waitingProposals(task);
	const main = mainCheckoutOf(task);
	const workspace = taskSession.workspace;
	const plan: Promise<FinishingPlan> = main
		? finishingPlan(task, main, { here: workspace?.root ?? "", sessions: openSessions(), pid: process.pid })
		: Promise.resolve({ main: "", choices: [] });
	let view: FinishView | undefined;
	const show = () =>
		ctx.ui.custom<FinishChoices | "aside" | undefined>((tui, _theme, _keybindings, done) => {
			view = new FinishView({
				task: task.name,
				askOutcome: !byAgent,
				finished: byAgent,
				ideas,
				lessons,
				plan,
				restore,
				paint: () => paintOf(ctx),
				requestRender: () => tui.requestRender(),
				done,
				height: () => overlayHeight(tui.terminal.rows, 12),
			});
			signal?.addEventListener("abort", () => done("aside"), { once: true });
			return view;
		}, OVERLAY);
	// Opened after the agent finished it, the dialog asks you something, so the session shows as waiting meanwhile.
	const choices = byAgent ? await show() : await showOwnOverlay(show);
	if (choices === "aside") return view?.state() ?? restore;
	if (!choices) {
		if (!byAgent) ctx.ui.notify(`${task.name} stays open`, "info");
		return undefined;
	}
	if (!byAgent) {
		const outcome = choices.outcome || "Finished";
		if (taskSession.current()?.id === task.id) await taskSession.finish(outcome);
		else await finishTask(task.project, task.id, outcome);
	}
	const said: string[] = [`Finished ${task.name}`];
	for (const idea of ideas) {
		const fate = choices.fates.get(idea.id) ?? "done";
		if (fate === "delete") await deleteIdea(idea);
		else await changeIdea(idea, (current) => ({ ...current, status: fate }));
		said.push(
			fate === "delete"
				? `deleted the idea "${idea.title}"`
				: `the idea "${idea.title}" is ${fate === "open" ? "open again" : "done"}`,
		);
	}
	for (const lesson of lessons) {
		const fate = choices.lessonFates.get(lesson.id) ?? "later";
		if (fate === "later") continue;
		try {
			if (fate === "accept") said.push(await acceptLesson(lessonStores(task.project), lesson));
			else {
				await rejectLesson(lesson);
				said.push(`Rejected "${lesson.title}"`);
			}
		} catch (error) {
			said.push(`Could not review "${lesson.title}": ${(error as Error).message}`);
		}
	}
	if (lessons.length > 0) lessonQueue.refresh();
	if (main && choices.ticked.length > 0) {
		const herdr = herdrHere();
		const finishing = await plan;
		// Moving a checkout to the default branch is the session's own switch, never one made elsewhere.
		taskSession.commandStarted();
		const outcome = await applyFinishing(finishing, choices.ticked, workspace?.root ?? "", herdr?.api).finally(() =>
			taskSession.commandEnded(),
		);
		said.push(...outcome.said);
		if (outcome.afterQuit) taskSession.afterQuit = { main, ...outcome.afterQuit };
	}
	log("tasks", said.join("; "));
	ctx.ui.notify(said.join("\n"), "info");
	return undefined;
}

function taskActions(ctx: ExtensionContext, after: { run?: () => Promise<void> }) {
	return {
		use: async (task: Task): Promise<ActionDone> => {
			if (taskSession.current()?.id === task.id) return { said: `This session works on ${task.name} already` };
			await taskSession.switchTo(task, "you");
			ctx.ui.notify(`This session works on ${task.name}`, "info");
			return { close: true };
		},
		create: async (name: string, goal: string): Promise<ActionDone> => {
			const task = await taskSession.create(name, { goal }, undefined, "you");
			ctx.ui.notify(`Created the task ${task.name} for this session`, "info");
			return { close: true };
		},
		rename: async (task: Task, name: string): Promise<ActionDone> => {
			await taskSession.rename(task, name);
			return { said: `Renamed ${task.name} to ${name}` };
		},
		finish: async (task: Task): Promise<ActionDone> => {
			after.run = async () => {
				await finishWithDialog(ctx, task, { byAgent: false });
			};
			return { close: true };
		},
		edit: async (task: Task): Promise<ActionDone> => {
			after.run = async () => {
				const said = await openInWorkspaceEditor(ctx.cwd, taskFile(task.project, task.name));
				if (said) ctx.ui.notify(said, "info");
			};
			return { close: true };
		},
		delete: async (task: Task): Promise<ActionDone> => {
			await taskSession.delete(task);
			return { said: `Deleted ${task.name}` };
		},
		reopen: async (task: Task): Promise<ActionDone> => {
			await reopenTask(task);
			return { said: `Reopened ${task.name}; a shows the open ones` };
		},
	};
}

async function showTasks(ctx: ExtensionCommandContext): Promise<void> {
	const project = taskSession.project;
	if (!project) return;
	const after: { run?: () => Promise<void> } = {};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, done) =>
				new TaskView({
					source: {
						tasks: () => listTasks(project),
						current: () => taskSession.current()?.id,
						sessionsOn: (task) =>
							openSessions().filter((record) => record.task?.id === task.id && record.pid !== process.pid).length,
						watch: (changed) => watchFolder(tasksDir(project), changed),
					},
					actions: taskActions(ctx, after),
					project: projectLabel(project),
					paint: () => paintOf(ctx),
					requestRender: () => tui.requestRender(),
					close: () => done(),
					height: () => overlayHeight(tui.terminal.rows, 10),
				}),
			OVERLAY,
		),
	);
	await after.run?.().catch((error: Error) => ctx.ui.notify(error.message, "error"));
}

/** An idea's text as a draft for your next message. */
function draftOf(idea: Idea): string {
	if (!idea.text) return idea.title;
	const title = idea.title.replace(/…$/, "");
	return idea.text.startsWith(title) ? idea.text : `${idea.title}\n\n${idea.text}`;
}

function ideaActions(ctx: ExtensionContext, after: { run?: () => Promise<void> }) {
	return {
		takeUp: async (idea: Idea): Promise<ActionDone> => {
			await taskSession.takeUpIdea(idea);
			const draft = ctx.ui.getEditorText();
			ctx.ui.setEditorText(draft.trim() ? `${draft.trimEnd()}\n\n${draftOf(idea)}` : draftOf(idea));
			log("tasks", `took up the idea ${idea.id}, drafting it into your next message`);
			return { close: true };
		},
		add: async (text: string): Promise<ActionDone> => {
			const idea = await addProjectIdea(ctx, text, false);
			return { said: `Added "${idea.title}"` };
		},
		edit: async (idea: Idea): Promise<ActionDone> => {
			after.run = async () => {
				const said = await openInWorkspaceEditor(ctx.cwd, ideaFile(idea));
				if (said) ctx.ui.notify(said, "info");
			};
			return { close: true };
		},
		done: async (idea: Idea): Promise<ActionDone> => {
			await changeIdea(idea, (current) => ({ ...current, status: "done" }));
			return { said: `"${idea.title}" is done` };
		},
		delete: async (idea: Idea): Promise<ActionDone> => {
			await deleteIdea(idea);
			return { said: `Deleted "${idea.title}"` };
		},
		reopen: async (idea: Idea): Promise<ActionDone> => {
			await changeIdea(idea, (current) => ({ ...current, status: "open" }));
			return { said: `"${idea.title}" is open again` };
		},
	};
}

async function addProjectIdea(ctx: ExtensionContext, typed: string, general: boolean): Promise<Idea> {
	const workspace = taskSession.workspace;
	const dir = general || !workspace ? generalIdeasDir(homedir()) : ideasDir(ensureProjectDir(workspace));
	const idea = await addIdea(dir, general || !workspace, {
		...splitIdea(typed),
		session: ctx.sessionManager.getSessionId(),
	});
	log("tasks", `added the idea ${idea.id}`);
	return idea;
}

async function showIdeas(ctx: ExtensionCommandContext): Promise<void> {
	const project = taskSession.project;
	const after: { run?: () => Promise<void> } = {};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, done) =>
				new IdeaView({
					source: {
						ideas: () => [
							...(project ? listIdeas(ideasDir(project)) : []),
							...listIdeas(generalIdeasDir(homedir()), true),
						],
						watch: (changed) => {
							const stops = [
								...(project ? [watchFolder(ideasDir(project), changed)] : []),
								watchFolder(generalIdeasDir(homedir()), changed),
							];
							return () => {
								for (const stop of stops) stop();
							};
						},
					},
					actions: ideaActions(ctx, after),
					project: project && projectLabel(project),
					paint: () => paintOf(ctx),
					requestRender: () => tui.requestRender(),
					close: () => done(),
					height: () => overlayHeight(tui.terminal.rows, 10),
				}),
			OVERLAY,
		),
	);
	await after.run?.().catch((error: Error) => ctx.ui.notify(error.message, "error"));
}

const TASK_USAGE =
	"/task shows the project's tasks; /task new <name> [goal] creates one; /task finish finishes this session's";

export function tasksInterface(pi: ExtensionAPI): void {
	pi.registerFlag("task", {
		type: "string",
		description: "Work on a task of the project, by its name, creating it if there is none",
	});
	registerTaskTools(pi);

	pi.registerMessageRenderer<TaskMessageDetails>(TASK_MESSAGE, (message, options, theme) => {
		const label = message.details?.label;
		const head = label
			? `${theme.fg("accent", "◆")} ${theme.fg("muted", "task")} ${theme.fg("accent", label)}`
			: `${theme.fg("accent", "◆")} ${theme.fg("muted", textOf(message.content).split("\n")[0] ?? "")}`;
		const body = options.expanded ? `\n${theme.fg("dim", textOf(message.content))}` : "";
		return new Text(`${head}${body}`, 1, 0);
	});
	pi.registerMessageRenderer(
		BRANCH_MESSAGE,
		(message, _options, theme) =>
			new Text(`${theme.fg("warning", "◆")} ${theme.fg("muted", textOf(message.content))}`, 1, 0),
	);

	pi.on("session_start", async (event, ctx) => {
		await taskSession.start(pi, ctx, event.reason);
	});

	pi.on("session_shutdown", async (event) => {
		taskSession.stop();
		if (event.reason !== "quit") return;
		await taskSession.releasePendingIdeas().catch(() => undefined);
		const afterQuit = taskSession.afterQuit;
		if (!afterQuit) return;
		// A restart, or herdr's, continues the session in the worktree, which goes only as you quit.
		await nextMacrotask();
		if (quitsForGood()) await removeAfterQuit(afterQuit.main, afterQuit, process.pid, herdrHere());
	});

	// The memory section, which holds the task state, is set with the briefing (src/agent/memory.ts).
	pi.on("before_agent_start", (event) => {
		if (event.messageType !== "user") return;
		const note = taskSession.externalChanges();
		if (!note) return;
		return { message: { customType: TASK_MESSAGE, content: note, display: true } };
	});

	pi.on("tool_call", (event) => {
		if (!event.parentToolCallId) taskSession.commandStarted();
	});
	pi.on("tool_result", (event) => {
		if (!event.parentToolCallId) taskSession.commandEnded();
	});

	pi.on("agent_settled", (_event, ctx) => {
		taskSession.settled();
		const finished = taskSession.finishedByAgent;
		taskSession.finishedByAgent = undefined;
		if (!finished || ctx.mode !== "tui") return;
		const ideas = takenIdeas(finished);
		const main = mainCheckoutOf(finished);
		// Nothing to ask of a task with no ideas, no lesson proposals waiting and nothing of its own in git.
		if (ideas.length === 0 && waitingProposals(finished).length === 0 && !main) return;
		// Never awaited here, which would hold every later handler of the run's end, the handoffs' among them, until you
		// answer, maybe hours later, once the prompt cache a handoff reads has expired.
		askAfterRun(finishingQuestion(finished));
	});

	pi.registerCommand("task", {
		description: "The project's tasks: work on one, create, rename, finish, edit, delete or reopen one",
		getArgumentCompletions: (prefix) =>
			["new", "finish"].filter((word) => word.startsWith(prefix)).map((word) => ({ value: word, label: word })),
		handler: async (args, ctx) => {
			const [sub = "", name, ...goal] = args.trim().split(/\s+/);
			if (sub === "new") {
				if (!name) {
					ctx.ui.notify("/task new <name> [goal] creates a task, as fix-login", "warning");
					return;
				}
				try {
					const task = await taskSession.create(name, { goal: goal.join(" ") }, undefined, "you");
					ctx.ui.notify(`Created the task ${task.name} for this session`, "info");
				} catch (error) {
					ctx.ui.notify((error as Error).message, "error");
				}
				return;
			}
			if (sub === "finish") {
				const task = taskSession.current();
				if (!task) ctx.ui.notify("This session has no task to finish; /task finishes any of them", "warning");
				else if (ctx.mode !== "tui") {
					await taskSession.finish(name ? [name, ...goal].join(" ") : "Finished");
					ctx.ui.notify(`Finished ${task.name}`, "info");
				} else await finishWithDialog(ctx, task, { byAgent: false });
				return;
			}
			if (sub) {
				ctx.ui.notify(TASK_USAGE, "warning");
				return;
			}
			if (ctx.mode !== "tui") {
				const project = taskSession.project;
				const tasks = project ? listTasks(project).filter((task) => task.status === "open") : [];
				ctx.ui.notify(tasks.length > 0 ? tasks.map((task) => task.name).join("\n") : "No open tasks.", "info");
				return;
			}
			await showTasks(ctx);
		},
	});

	pi.registerCommand("idea", {
		description: "Note an idea with /idea <text>, --general for one of no project; /idea shows them",
		handler: async (args, ctx) => {
			const general = /(^|\s)--general(\s|$)/.test(args);
			const typed = args.replace(/(^|\s)--general(?=\s|$)/, " ").trim();
			if (typed) {
				try {
					const idea = await addProjectIdea(ctx, typed, general);
					ctx.ui.notify(`Added the idea "${idea.title}"${idea.general ? " to the general ones" : ""}`, "info");
				} catch (error) {
					ctx.ui.notify((error as Error).message, "error");
				}
				return;
			}
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/idea shows the ideas in the interactive mode; /idea <text> adds one", "info");
				return;
			}
			await showIdeas(ctx);
		},
	});
}

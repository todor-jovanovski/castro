// The session's task (the spec's "Tasks and sessions"): which task a session works on, and keeping its task state. A
// new session takes the task castro --task names, or the open task of its branch when that is not the default branch,
// and says so; a continued or resumed session keeps the task it had, which its entries record. The task state loads
// into the system prompt once, as the session starts, so the prompt cache stays valid: a task attached later arrives as
// a message, and changes made outside the session, as by you in the editor, as a short note with your next message.
// The session's own branch switches are added to its task's branches; one made elsewhere in its checkout is told.
// It lives at module level, since pi rebuilds the extension runtime on /reload and as it replaces the session.
import { type FSWatcher, watch } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ensureProjectDir, folderOnly, rememberProject, type Workspace, workspaceOf } from "../editor/workspace.ts";
import { TASK_ENTRY } from "../history/entries.ts";
import { log } from "../log.ts";
import { branchOf, defaultBranch, headFile } from "../tasks/git.ts";
import {
	changeIdea,
	findIdea,
	type Idea,
	ideasDir,
	listIdeas,
	openIdeaCount,
	renameTaskInIdeas,
	takeUpIdea,
} from "../tasks/ideas.ts";
import {
	changedParts,
	emptyState,
	HEADINGS,
	renderStateForAgent,
	type SectionName,
	STATE_TOKEN_CAP,
	type StatePart,
	stateTokens,
	type TaskState,
	withSections,
} from "../tasks/task-state.ts";
import {
	asTaskName,
	changeTask,
	createTask,
	deleteTask,
	findTask,
	progress,
	readTask,
	renameTask,
	type Task,
	taskFile,
	taskForBranch,
	taskLabel,
	taskNameProblem,
	withItem,
} from "../tasks/tasks.ts";
import { type BranchSwitch, BranchWatch } from "./branch-watch.ts";
import { setSessionTask } from "./open-session.ts";
import { onUserCommand } from "./user-commands.ts";

/** The messages that bring the session a task's state, or say what changed of it outside the session. */
export const TASK_MESSAGE = "castro-task";
/** The messages that tell the agent of a branch switch made elsewhere in its checkout. */
export const BRANCH_MESSAGE = "castro-branch";
/** The system prompt's section Castro keeps the session's memory in. */
export const MEMORY_SECTION = "memory";
/** How long a burst of file events gathers before Castro reads again. */
const SETTLE_MS = 100;

interface TaskEntry {
	id: string | null;
	project?: string;
	name?: string;
}

export interface TaskMessageDetails {
	name: string;
	label: string;
}

export type SectionChanges = Partial<Record<SectionName, string>>;

/** Why a task state update wrote nothing, for the agent to put right. */
export class TaskStateConflict extends Error {}

function list(items: readonly string[]): string {
	if (items.length <= 1) return items.join("");
	return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function partsText(parts: readonly StatePart[]): string {
	return parts
		.map((part) => {
			const text = part.text || "(now empty)";
			return part.heading ? `## ${part.heading}\n${text}` : text;
		})
		.join("\n\n");
}

/** The task's place, as its state's first line shows it to the agent. */
function taskSummary(task: Task): string {
	const { done, total } = progress(task);
	const bits = [
		task.status,
		total > 0 ? `plan ${done}/${total}` : "",
		task.branches.length > 0 ? `${task.branches.length === 1 ? "branch" : "branches"} ${task.branches.join(", ")}` : "",
	].filter(Boolean);
	return `${task.name} (${bits.join(", ")})`;
}

class TaskSession {
	#pi: ExtensionAPI | undefined;
	#ctx: ExtensionContext | undefined;
	#workspace: Workspace | undefined;
	#base: string | undefined;
	#task: { project: string; id: string } | undefined;
	/** The task state as the agent knows it: as loaded, as it wrote it, and as it was told it changed. */
	#known: TaskState | undefined;
	/** What the session's memory holds as it started: its task, as its file had it then, and the open ideas. */
	#memory: { task?: Task; fresh: boolean; ideas: number } = { fresh: false, ideas: 0 };
	/** Ideas you took up in this session, which the next task it creates or takes up takes up too. */
	#pendingIdeas: Idea[] = [];
	#taskWatcher: { watcher: FSWatcher; name: string } | undefined;
	#headWatcher: FSWatcher | undefined;
	#branchWatch: BranchWatch | undefined;
	#stopUserCommands: (() => void) | undefined;
	#flagApplied = false;
	#timers = new Set<NodeJS.Timeout>();
	/** Finishing the agent asked for, whose dialog waits until the run settles. */
	finishedByAgent: Task | undefined;
	/** The worktree to remove once the agent quits, and the branch it holds. */
	afterQuit: { main: string; worktree: string; branch?: string } | undefined;

	get workspace(): Workspace | undefined {
		return this.#workspace;
	}

	get project(): string | undefined {
		return this.#workspace?.projectDir;
	}

	get branch(): string | undefined {
		return this.#branchWatch?.branch;
	}

	get defaultBranch(): string | undefined {
		return this.#base;
	}

	/**
	 * The section of the system prompt Castro keeps, as the session started, with its briefing when it has one, and the
	 * index of the project's lessons.
	 */
	memory(briefing = "", lessons = ""): string {
		return memoryText({ ...this.#memory, briefing, lessons });
	}

	/** The session's task as its file has it now. */
	current(): Task | undefined {
		return this.#task && findTask(this.#task.project, this.#task.id);
	}

	async start(pi: ExtensionAPI, ctx: ExtensionContext, reason: string): Promise<void> {
		this.#stopWatching();
		this.#pi = pi;
		this.#ctx = ctx;
		this.#task = undefined;
		this.#known = undefined;
		this.finishedByAgent = undefined;
		let workspace: Workspace;
		try {
			workspace = workspaceOf(ctx.cwd);
		} catch {
			workspace = folderOnly(ctx.cwd);
		}
		this.#workspace = workspace;
		rememberProject(workspace);
		this.#base = workspace.git ? defaultBranch(workspace.root) : undefined;
		this.#watchBranch(workspace);
		const flag = reason === "startup" && !this.#flagApplied ? pi.getFlag("task") : undefined;
		this.#flagApplied = true;
		let said: string | undefined;
		let fresh = false;
		try {
			const chosen = await this.#choose(ctx, typeof flag === "string" ? flag : undefined);
			said = chosen.said;
			if (chosen.task) fresh = await this.#take(chosen.task, { record: chosen.record });
		} catch (error) {
			said = (error as Error).message;
			log("tasks", `choosing the session's task failed: ${said}`);
		}
		const project = this.project;
		this.#memory = { task: this.current(), fresh, ideas: project ? openIdeaCount(project) : 0 };
		this.#publish();
		if (said) this.#notify(said);
	}

	stop(): void {
		this.#stopWatching();
		this.#ctx = undefined;
	}

	#stopWatching(): void {
		this.#taskWatcher?.watcher.close();
		this.#taskWatcher = undefined;
		this.#headWatcher?.close();
		this.#headWatcher = undefined;
		this.#stopUserCommands?.();
		this.#stopUserCommands = undefined;
		this.#branchWatch = undefined;
		for (const timer of this.#timers) clearTimeout(timer);
		this.#timers.clear();
	}

	#later(fn: () => void): void {
		const timer = setTimeout(() => {
			this.#timers.delete(timer);
			fn();
		}, SETTLE_MS);
		timer.unref();
		this.#timers.add(timer);
	}

	/** Which task a session starts with, and what to say of it. */
	async #choose(
		ctx: ExtensionContext,
		flag: string | undefined,
	): Promise<{ task?: Task; record: boolean; said?: string }> {
		const project = this.project as string;
		if (flag !== undefined) return await this.#named(flag);
		const entries = ctx.sessionManager.getEntries();
		let recorded: TaskEntry | undefined;
		for (const entry of entries) {
			if (entry.type === "custom" && entry.customType === TASK_ENTRY) recorded = entry.data as TaskEntry;
		}
		if (recorded) {
			if (!recorded.id) return { record: false };
			const task = findTask(recorded.project ?? project, recorded.id);
			if (!task) return { record: true, said: `The task ${recorded.name ?? ""} this session worked on is gone` };
			if (task.status === "finished") return { record: true };
			return { task, record: false };
		}
		const isNew = !entries.some((entry) => entry.type === "message");
		const branch = this.branch;
		if (!isNew || !branch || branch === this.#base) return { record: false };
		const task = taskForBranch(project, branch);
		if (!task) return { record: false };
		if (task.status === "finished")
			return { record: false, said: `${branch} is the branch of the finished task ${task.name}; /task reopens it` };
		return {
			task,
			record: true,
			said: `This session works on the task ${task.name}, as its branch ${branch} is checked out`,
		};
	}

	/** The task castro --task names: taken, reopened if finished, or created on the branch the session is on. */
	async #named(typed: string): Promise<{ task?: Task; record: boolean; said?: string }> {
		const project = this.project as string;
		const name = taskNameProblem(typed) ? asTaskName(typed) : typed;
		const problem = taskNameProblem(name);
		if (problem) return { record: false, said: `castro --task ${typed}: ${problem}` };
		const existing = readTask(project, name);
		if (existing?.status === "open") return { task: existing, record: true, said: `This session works on ${name}` };
		if (existing) {
			const reopened = await reopenTask(existing);
			return { task: reopened, record: true, said: `Reopened the finished task ${name} for this session` };
		}
		ensureProjectDir(this.#workspace as Workspace);
		const task = await createTask(project, { name, state: emptyState(), branch: this.#taskBranch() });
		log("tasks", `created the task ${name}, as castro --task named it`);
		return { task, record: true, said: `Created the task ${name} for this session` };
	}

	/** The branch a task created now is created on: the session's, unless it is the default branch. */
	#taskBranch(): string | undefined {
		const branch = this.branch;
		return branch && branch !== this.#base ? branch : undefined;
	}

	/**
	 * Makes a task the session's: records it in the session and the session on the task, takes up the ideas you took
	 * up meanwhile, and watches its file. Says whether the checkout is a worktree just made for it.
	 */
	async #take(task: Task, { record }: { record: boolean }): Promise<boolean> {
		const pi = this.#pi;
		const ctx = this.#ctx;
		if (!pi || !ctx) return false;
		this.#task = { project: task.project, id: task.id };
		if (record) pi.appendEntry<TaskEntry>(TASK_ENTRY, { id: task.id, project: task.project, name: task.name });
		const here = this.#workspace?.root;
		const fresh = !!here && task.fresh.includes(here);
		const session = ctx.sessionManager.getSessionId();
		const taken = await changeTask(task.project, task.id, (current) => ({
			...current,
			worked: Date.now(),
			sessions: withItem(current.sessions, session),
			fresh: current.fresh.filter((path) => path !== here),
		}));
		let state = (taken ?? task).state;
		for (const idea of this.#pendingIdeas.splice(0)) await this.#takeUp(idea, taken ?? task);
		state = findTask(task.project, task.id)?.state ?? state;
		this.#known = state;
		this.#watchTask(task);
		log("tasks", `the session works on the task ${task.name}`);
		return fresh;
	}

	async #takeUp(idea: Idea, task: Task): Promise<Idea | undefined> {
		const taken = await takeUpIdea(idea, task.project, task.name);
		if (!taken) return undefined;
		await changeTask(task.project, task.id, (current) => ({ ...current, ideas: withItem(current.ideas, taken.id) }));
		log("tasks", `the task ${task.name} took up the idea ${taken.id}`);
		return taken;
	}

	#detach(): void {
		this.#task = undefined;
		this.#known = undefined;
		this.#taskWatcher?.watcher.close();
		this.#taskWatcher = undefined;
		this.#pi?.appendEntry<TaskEntry>(TASK_ENTRY, { id: null });
		this.#publish();
	}

	/** Has the message box, herdr and the orchestrator show the session's task. */
	#publish(): void {
		const task = this.current();
		setSessionTask(
			this.project,
			task && task.status === "open" ? { id: task.id, name: task.name, label: taskLabel(task) } : undefined,
		);
	}

	#watchTask(task: Task): void {
		this.#taskWatcher?.watcher.close();
		this.#taskWatcher = undefined;
		try {
			const watcher = watch(dirname(taskFile(task.project, task.name)), { persistent: false }, () =>
				this.#later(() => this.#taskChanged()),
			);
			watcher.on("error", () => watcher.close());
			this.#taskWatcher = { watcher, name: task.name };
		} catch {}
	}

	/** The task's file changed: its label may have, and a rename moves its folder, which is watched anew. */
	#taskChanged(): void {
		const task = this.current();
		if (task && task.name !== this.#taskWatcher?.name) this.#watchTask(task);
		this.#publish();
	}

	#watchBranch(workspace: Workspace): void {
		const head = workspace.git ? headFile(workspace.root) : undefined;
		if (!head) return;
		const watcher = new BranchWatch(() => branchOf(head), {
			own: (change) => void this.#ownSwitch(change),
			elsewhere: (change) => this.#switchedElsewhere(change),
		});
		this.#branchWatch = watcher;
		this.#stopUserCommands = onUserCommand({ started: () => watcher.started(), ended: () => watcher.ended() });
		try {
			const files = watch(dirname(head), { persistent: false }, (_event, file) => {
				if (file === "HEAD") this.#later(() => watcher.check());
			});
			files.on("error", () => files.close());
			this.#headWatcher = files;
		} catch {}
	}

	/** A command of the session starts or ends, for the branch watch. */
	commandStarted(): void {
		this.#branchWatch?.started();
	}

	commandEnded(): void {
		this.#branchWatch?.ended();
	}

	settled(): void {
		this.#branchWatch?.settle();
	}

	async #ownSwitch({ to }: BranchSwitch): Promise<void> {
		const task = this.current();
		if (!task || !to || to === this.#base || task.branches.includes(to)) return;
		await changeTask(task.project, task.id, (current) => ({ ...current, branches: withItem(current.branches, to) }));
		log("tasks", `the task ${task.name} has the branch ${to}, which its session switched to`);
	}

	#switchedElsewhere({ from, to }: BranchSwitch): void {
		const task = this.current();
		const name = (branch: string | undefined) => branch ?? "a detached HEAD";
		const foreign = task && to && !task.branches.includes(to) ? `, which is not a branch of its task ${task.name}` : "";
		const text = `This checkout's branch changed from ${name(from)} to ${name(to)} outside this session, as by another agent or a command elsewhere${foreign}. Check which branch you are on before you commit.`;
		log("tasks", `the branch changed from ${name(from)} to ${name(to)} outside the session`);
		const pi = this.#pi;
		const ctx = this.#ctx;
		if (!pi || !ctx) return;
		if (ctx.hasUI) ctx.ui.notify(`The branch changed to ${name(to)} outside this session${foreign}`, "warning");
		pi.sendMessage(
			{ customType: BRANCH_MESSAGE, content: text, display: true },
			{ deliverAs: ctx.isIdle() ? "nextTurn" : "steer" },
		);
	}

	#notify(text: string): void {
		const ctx = this.#ctx;
		if (ctx?.hasUI) ctx.ui.notify(text, "info");
	}

	/**
	 * What changed of the session's task outside it since the agent last knew it, as a short note for your next
	 * message: the parts that changed, or that the task went.
	 */
	externalChanges(): string | undefined {
		const known = this.#task;
		if (!known || !this.#known) return undefined;
		const task = findTask(known.project, known.id);
		if (!task) {
			this.#detach();
			return "This session's task was deleted outside it, so the session has no task now.";
		}
		if (task.status === "finished") {
			this.#detach();
			return `The task ${task.name} was finished outside this session, which has no task now.`;
		}
		const parts = changedParts(this.#known, task.state);
		if (parts.length === 0) return undefined;
		this.#known = task.state;
		const headings = parts.map((part) => part.heading ?? "the text above its sections");
		return `The task state of ${task.name} was changed outside this session, in ${list(headings)}, which now ${parts.length === 1 ? "reads" : "read"}:\n\n${partsText(parts)}`;
	}

	/**
	 * Creates a task and makes it the session's, taking up an idea, by its id, if it names one; created by you, its
	 * state reaches the agent as a message.
	 */
	async create(name: string, sections: SectionChanges, ideaId?: string, by: "agent" | "you" = "agent"): Promise<Task> {
		const workspace = this.#workspace;
		if (!workspace) throw new Error("The session has not started");
		const problem = taskNameProblem(name);
		if (problem) throw new Error(problem);
		const idea = ideaId ? findIdea(workspace.projectDir, ideaId) : undefined;
		if (ideaId && !idea) throw new Error(`There is no idea ${ideaId}; the idea tool lists them`);
		ensureProjectDir(workspace);
		const ctx = this.#ctx;
		const task = await createTask(workspace.projectDir, {
			name,
			state: withSections(emptyState(), sections),
			branch: this.#taskBranch(),
			session: ctx?.sessionManager.getSessionId(),
		});
		if (idea) await this.#takeUp(idea, task);
		await this.#take(findTask(task.project, task.id) ?? task, { record: true });
		this.#publish();
		log("tasks", `created the task ${name}`);
		const created = this.current() ?? task;
		if (by === "you")
			this.#sendState(
				created,
				`This session's task is now ${taskSummary(created)}, which you created. Its task state:`,
			);
		return created;
	}

	/** Makes another task the session's; by you, its state reaches the agent as a message. */
	async switchTo(task: Task, by: "agent" | "you"): Promise<Task> {
		if (task.status === "finished") throw new Error(`The task ${task.name} is finished; /task reopens it`);
		await this.#take(task, { record: true });
		this.#publish();
		const current = this.current() ?? task;
		if (by === "you") this.#sendState(current, `This session's task is now ${taskSummary(current)}. Its task state:`);
		return current;
	}

	#sendState(task: Task, heading: string): void {
		const pi = this.#pi;
		const ctx = this.#ctx;
		if (!pi || !ctx) return;
		const content = `${heading}\n\n${renderStateForAgent(task.state) || "(empty)"}`;
		pi.sendMessage<TaskMessageDetails>(
			{ customType: TASK_MESSAGE, content, display: true, details: { name: task.name, label: taskLabel(task) } },
			{ deliverAs: ctx.isIdle() ? "nextTurn" : "steer" },
		);
	}

	/**
	 * Writes whole sections of the session's task state, under the lock. Nothing is written when a section it writes
	 * changed outside the session since the agent last knew it, which it is told of to merge, or when the state would
	 * pass its cap.
	 */
	async update(changes: SectionChanges): Promise<Task> {
		const known = this.#task;
		if (!known) throw new Error("This session has no task: create one, or switch to one, with the task tool");
		let conflict: StatePart[] = [];
		let tokens = 0;
		const updated = await changeTask(known.project, known.id, (current) => {
			const before = this.#known ?? current.state;
			const names = Object.keys(changes) as SectionName[];
			conflict = changedParts(before, current.state).filter((part) => names.includes(part.key as SectionName));
			if (conflict.length > 0) throw new TaskStateConflict();
			const state = withSections(current.state, changes);
			tokens = stateTokens(state);
			if (tokens > STATE_TOKEN_CAP) throw new TaskStateConflict();
			return { ...current, state, worked: Date.now() };
		}).catch((error: Error) => {
			if (!(error instanceof TaskStateConflict)) throw error;
			if (conflict.length > 0) {
				const current = this.current();
				if (current && this.#known) this.#known = withSectionsFrom(this.#known, current.state, conflict);
				throw new TaskStateConflict(
					`Nothing was written: ${list(conflict.map((part) => part.heading ?? ""))} changed outside this session since you last saw ${conflict.length === 1 ? "it" : "them"}, and now ${conflict.length === 1 ? "reads" : "read"}:\n\n${partsText(conflict)}\n\nWrite ${conflict.length === 1 ? "it" : "them"} again with both changes.`,
				);
			}
			throw new TaskStateConflict(
				`Nothing was written: the task state would take about ${tokens} tokens, past its cap of about ${STATE_TOKEN_CAP}, and it loads into every session of the task. Condense it in the same call, finished steps first, as one line for all of them.`,
			);
		});
		if (!updated) {
			this.#detach();
			throw new Error("This session's task was deleted outside it");
		}
		this.#known = updated.state;
		this.#publish();
		return updated;
	}

	/** Finishes the session's task with its outcome, which leaves the session without one. */
	async finish(outcome: string): Promise<Task> {
		const known = this.#task;
		if (!known) throw new Error("This session has no task to finish");
		const finished = await finishTask(known.project, known.id, outcome);
		if (!finished) throw new Error("This session's task was deleted outside it");
		this.#detach();
		log("tasks", `finished the task ${finished.name}: ${outcome}`);
		return finished;
	}

	/** Renames a task, following the rename in the ideas that name it. */
	async rename(task: Task, name: string): Promise<Task> {
		const renamed = await renameTask(task.project, task.id, name);
		await renameTaskInIdeas(task.project, task.name, name);
		if (this.#task?.id === task.id) {
			this.#watchTask(renamed);
			this.#publish();
		}
		log("tasks", `renamed the task ${task.name} to ${name}`);
		return renamed;
	}

	async delete(task: Task): Promise<void> {
		await deleteTask(task.project, task.id);
		for (const id of task.ideas) {
			const idea = findIdea(task.project, id);
			if (idea?.status === "taken")
				await changeIdea(idea, (current) => ({
					...current,
					status: "open",
					tasks: current.tasks.filter((name) => name !== task.name),
				}));
		}
		if (this.#task?.id === task.id) this.#detach();
		log("tasks", `deleted the task ${task.name}`);
	}

	/** Takes up an idea you chose: now for the session's task, or else for the next task the session takes. */
	async takeUpIdea(idea: Idea): Promise<void> {
		const task = this.current();
		if (task) {
			await this.#takeUp(idea, task);
			return;
		}
		const taken = await changeIdea(idea, (current) => ({ ...current, status: "taken" }));
		if (taken) this.#pendingIdeas.push(taken);
	}

	/** Gives back the ideas you took up that no task took up, as the agent quits. */
	async releasePendingIdeas(): Promise<void> {
		for (const idea of this.#pendingIdeas.splice(0)) {
			await changeIdea(idea, (current) => (current.tasks.length > 0 ? current : { ...current, status: "open" }));
		}
	}
}

export interface MemoryParts {
	task?: Task;
	/** Whether the checkout is a worktree just made for the task. */
	fresh: boolean;
	ideas: number;
	briefing?: string;
	/** The index of the project's accepted lessons. */
	lessons?: string;
}

/**
 * The section of the system prompt Castro keeps for a session, as it starts: a new session's briefing, the index of
 * the project's lessons, its task's state, or that it has none yet, and how many open ideas its project has, which a
 * briefing says itself.
 */
export function memoryText({ task, fresh, ideas, briefing = "", lessons = "" }: MemoryParts): string {
	const lines: string[] = [briefing, lessons].filter(Boolean);
	if (task) {
		lines.push(`This session's task is ${taskSummary(task)}. Its task state, as this session started:`);
		lines.push(renderStateForAgent(task.state) || "(empty: give it a goal and a plan with the task tool)");
		if (fresh)
			lines.push(
				"This checkout is a worktree just made for the task, so install what the project needs before building or testing.",
			);
	} else lines.push("This session has no task yet.");
	if (ideas > 0 && !briefing)
		lines.push(`The project has ${ideas} open ${ideas === 1 ? "idea" : "ideas"}; the idea tool lists them.`);
	return lines.join("\n\n");
}

/** A state with some parts as another state has them, as the agent was just told they are. */
function withSectionsFrom(state: TaskState, from: TaskState, parts: readonly StatePart[]): TaskState {
	const changes: SectionChanges = {};
	for (const part of parts) {
		if (part.key in HEADINGS) changes[part.key as SectionName] = from.sections[part.key as SectionName] ?? "";
	}
	return withSections(state, changes);
}

export async function finishTask(project: string, id: string, outcome: string): Promise<Task | undefined> {
	return await changeTask(project, id, (current) => ({
		...current,
		status: "finished",
		finished: Date.now(),
		state: withSections(current.state, { outcome }),
	}));
}

export async function reopenTask(task: Task): Promise<Task> {
	const reopened = await changeTask(task.project, task.id, (current) => ({
		...current,
		status: "open",
		finished: undefined,
		worked: Date.now(),
		state: withSections(current.state, { outcome: "" }),
	}));
	if (!reopened) throw new Error(`The task ${task.name} is gone`);
	log("tasks", `reopened the task ${task.name}`);
	return reopened;
}

/** The ideas of a project that a task took up and that are still taken up, which finishing asks the fate of. */
export function takenIdeas(task: Task): Idea[] {
	return listIdeas(ideasDir(task.project)).filter((idea) => task.ideas.includes(idea.id) && idea.status === "taken");
}

export const taskSession = new TaskSession();

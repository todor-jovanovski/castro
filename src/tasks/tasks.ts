// A project's tasks (CONTEXT.md, "Task"; the spec's "Tasks and sessions"): each in a folder of its own under the
// project's folder, tasks/<name>/task.md, its state in Markdown under a header Castro keeps with its id, status,
// branches, the ideas it took up and its sessions. The id stays as a task is renamed, so the sessions on it keep it.
// Every change reads, changes and writes the file under the project's tasks lock.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { type Header, headerList, headerText, parseFrontMatter, writeFrontMatter } from "./front-matter.ts";
import { withLock } from "./lock.ts";
import { goalLine, type Progress, parseState, progressOf, renderStateFile, type TaskState } from "./task-state.ts";

export type TaskStatus = "open" | "finished";

export interface Task {
	/** Its short name, which names its folder and which you type, as in castro --task. */
	name: string;
	/** The project folder it belongs to. */
	project: string;
	/** Stays as it is renamed. */
	id: string;
	status: TaskStatus;
	/** When it was created, in milliseconds since the epoch. */
	created: number;
	/** When it was last worked on. */
	worked: number;
	finished?: number;
	branches: string[];
	/** The ideas it took up, by their ids. */
	ideas: string[];
	/** The sessions that worked on it, by their ids. */
	sessions: string[];
	/** Worktrees made for it that no session has started in yet, which its first session there sets up. */
	fresh: string[];
	state: TaskState;
}

/** How long an open task can go untouched before it shows as stale. */
export const STALE_MS = 14 * 24 * 60 * 60 * 1000;

const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const MAX_NAME = 48;

export function tasksDir(project: string): string {
	return join(project, "tasks");
}

export function taskFile(project: string, name: string): string {
	return join(tasksDir(project), name, "task.md");
}

/** Why a name cannot be a task's, or undefined if it can. */
export function taskNameProblem(name: string): string | undefined {
	if (!name) return "A task needs a name";
	if (name.length > MAX_NAME) return `A task's name is at most ${MAX_NAME} characters`;
	if (!NAME.test(name))
		return "A task's name is lowercase letters, digits, dots, dashes and underscores, as in fix-login";
	return undefined;
}

/** A name as you might type it, made a task's: lowercase, with dashes for spaces. */
export function asTaskName(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/[\s/]+/g, "-")
		.replace(/[^a-z0-9._-]/g, "")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._]+|[-.]+$/g, "")
		.slice(0, MAX_NAME);
}

function time(header: Header, key: string): number | undefined {
	const text = headerText(header, key);
	const parsed = text ? Date.parse(text) : Number.NaN;
	return Number.isNaN(parsed) ? undefined : parsed;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

/** A task as its file has it, or undefined if there is none. */
export function readTask(project: string, name: string): Task | undefined {
	let text: string;
	try {
		text = readFileSync(taskFile(project, name), "utf8");
	} catch {
		return undefined;
	}
	const { header, body } = parseFrontMatter(text);
	const created = time(header, "created") ?? 0;
	return {
		name,
		project,
		id: headerText(header, "id") ?? name,
		status: headerText(header, "status") === "finished" ? "finished" : "open",
		created,
		worked: time(header, "worked") ?? created,
		finished: time(header, "finished"),
		branches: headerList(header, "branches"),
		ideas: headerList(header, "ideas"),
		sessions: headerList(header, "sessions"),
		fresh: headerList(header, "fresh"),
		state: parseState(body),
	};
}

export function renderTask(task: Task): string {
	const header: Header = {
		id: task.id,
		status: task.status,
		created: iso(task.created),
		worked: iso(task.worked),
		...(task.finished === undefined ? {} : { finished: iso(task.finished) }),
		branches: task.branches,
		ideas: task.ideas,
		sessions: task.sessions,
		fresh: task.fresh,
	};
	return writeFrontMatter(header, renderStateFile(task.name, task.state));
}

function writeTask(task: Task): void {
	writeFileAtomically(taskFile(task.project, task.name), renderTask(task));
}

/** Every task of a project, open or finished. */
export function listTasks(project: string): Task[] {
	let entries: string[];
	try {
		entries = readdirSync(tasksDir(project));
	} catch {
		return [];
	}
	return entries.flatMap((entry) => (entry.startsWith(".") ? [] : (readTask(project, entry) ?? [])));
}

/** The project's open tasks, the latest worked on first. */
export function openTasks(project: string): Task[] {
	return listTasks(project)
		.filter((task) => task.status === "open")
		.sort((a, b) => b.worked - a.worked);
}

export function findTask(project: string, id: string): Task | undefined {
	return listTasks(project).find((task) => task.id === id);
}

/** The task a branch belongs to, open ones first, then the latest worked on. */
export function taskForBranch(project: string, branch: string): Task | undefined {
	return listTasks(project)
		.filter((task) => task.branches.includes(branch))
		.sort((a, b) => (a.status === b.status ? b.worked - a.worked : a.status === "open" ? -1 : 1))[0];
}

export function isStale(task: Task, now: number = Date.now()): boolean {
	return task.status === "open" && now - task.worked > STALE_MS;
}

export function progress(task: Task): Progress {
	return progressOf(task.state);
}

export function goal(task: Task): string {
	return goalLine(task.state);
}

/** A task's name with the plan's progress, as the message box, Casterm and the orchestrator show it: restart-command 2/5. */
export function taskLabel(task: Pick<Task, "name" | "state">): string {
	const { done, total } = progressOf(task.state);
	return total > 0 ? `${task.name} ${done}/${total}` : task.name;
}

export interface NewTask {
	name: string;
	state: TaskState;
	/** The branch it is created on, unless that is the default branch. */
	branch?: string;
	ideas?: string[];
	session?: string;
	/** A worktree made for it that no session has started in yet. */
	fresh?: string;
}

/** Creates a task, or throws saying why it cannot be. */
export async function createTask(project: string, created: NewTask, now: number = Date.now()): Promise<Task> {
	const problem = taskNameProblem(created.name);
	if (problem) throw new Error(problem);
	return await withLock(tasksDir(project), () => {
		const existing = readTask(project, created.name);
		if (existing)
			throw new Error(
				existing.status === "open"
					? `The task ${created.name} exists already`
					: `A finished task is named ${created.name}; reopen it with /task, or choose another name`,
			);
		const task: Task = {
			name: created.name,
			project,
			id: randomBytes(4).toString("hex"),
			status: "open",
			created: now,
			worked: now,
			branches: created.branch ? [created.branch] : [],
			ideas: created.ideas ?? [],
			sessions: created.session ? [created.session] : [],
			fresh: created.fresh ? [created.fresh] : [],
			state: created.state,
		};
		writeTask(task);
		return task;
	});
}

/**
 * Changes a task under the lock, by its id, reading it afresh first; change returns the task as it should be, or
 * throws to leave it as it was. Undefined if the task is gone.
 */
export async function changeTask(project: string, id: string, change: (task: Task) => Task): Promise<Task | undefined> {
	return await withLock(tasksDir(project), () => {
		const task = findTask(project, id);
		if (!task) return undefined;
		const changed = change(task);
		if (changed.name !== task.name) throw new Error("A task is renamed with renameTask");
		writeTask(changed);
		return changed;
	});
}

export async function renameTask(project: string, id: string, name: string): Promise<Task> {
	const problem = taskNameProblem(name);
	if (problem) throw new Error(problem);
	return await withLock(tasksDir(project), () => {
		const task = findTask(project, id);
		if (!task) throw new Error("The task is gone");
		if (task.name === name) return task;
		if (existsSync(join(tasksDir(project), name))) throw new Error(`A task is named ${name} already`);
		renameSync(join(tasksDir(project), task.name), join(tasksDir(project), name));
		const renamed = { ...task, name };
		writeTask(renamed);
		return renamed;
	});
}

export async function deleteTask(project: string, id: string): Promise<Task | undefined> {
	return await withLock(tasksDir(project), () => {
		const task = findTask(project, id);
		if (task) rmSync(join(tasksDir(project), task.name), { recursive: true, force: true });
		return task;
	});
}

/** Adds what has to be on a list, if it is not. */
export function withItem(list: readonly string[], item: string): string[] {
	return list.includes(item) ? [...list] : [...list, item];
}

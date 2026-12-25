// Starting an agent on a task from the orchestrator, or on a task created there (the spec's "Open sessions and the
// orchestrator"): it asks for the path the agent starts in. An existing checkout of the task's project starts it in a
// tab of that checkout's session in Casterm, opening one where there is none. A path that does not exist becomes, for a
// task of a git project, a worktree there on the task's branch, or on a new branch named after the task, and the agent
// is told it is new; for any other new task, a new folder, created with its parents, as a new project whose first task
// this is. Outside Casterm, Castro still creates the folder or worktree, then gives the command that starts the agent
// there.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { CastermApi } from "../casterm/api.ts";
import { log } from "../log.ts";
import { checkoutsOf, currentBranch, defaultBranch, git } from "../tasks/git.ts";
import { emptyState, withSections } from "../tasks/task-state.ts";
import { changeTask, createTask, openTasks, readTask, type Task, withItem } from "../tasks/tasks.ts";
import {
	ensureProjectDir,
	projectLabel,
	projectsDir,
	readProjectFile,
	type Workspace,
	withoutRepositoryVariables,
	workspaceOf,
} from "../workspace.ts";
import type { ProjectTasks } from "./overview.ts";

/** Every project's open tasks, from the project folders under ~/.castro/projects. */
export function projectTasks(home: string = homedir()): ProjectTasks[] {
	let entries: string[];
	try {
		entries = readdirSync(projectsDir(home));
	} catch {
		return [];
	}
	return entries.flatMap((entry) => {
		const project = join(projectsDir(home), entry);
		const tasks = openTasks(project);
		if (tasks.length === 0) return [];
		return [{ project, label: projectLabel(project), main: readProjectFile(project)?.main, tasks }];
	});
}

/** Where an agent on a task starts unless you say otherwise: the checkout with its branch, or its project's main one. */
export function placeOf(task: Task, main: string | undefined): string {
	if (!main) return "";
	const checkout = checkoutsOf(main).find((candidate) => candidate.branch && task.branches.includes(candidate.branch));
	return checkout?.path ?? main;
}

/** A path as you typed it: ~ for your home folder, and relative to it. */
export function typedPath(typed: string, home: string = homedir()): string {
	const trimmed = typed.trim();
	if (trimmed === "~") return home;
	if (trimmed.startsWith("~/")) return join(home, trimmed.slice(2));
	return isAbsolute(trimmed) ? resolve(trimmed) : resolve(home, trimmed);
}

export type StartPlan =
	/** An existing checkout of the task's project. */
	| { kind: "checkout"; workspace: Workspace }
	/** A worktree to make, on the task's branch or a new one. */
	| { kind: "worktree"; main: string; path: string; branch: string; existing: boolean; base?: string; project: string }
	/** A new folder, as a new project. */
	| { kind: "folder"; path: string };

/** What starting at a path means for a task, or for a new task of a project; throws saying why it cannot. */
export function planStart(
	path: string,
	target: { task: Task; main?: string } | { name: string; project?: string; main?: string },
): StartPlan {
	if (existsSync(path)) {
		if (!statSync(path).isDirectory()) throw new Error(`${path} is a file, not a folder to start in`);
		const workspace = workspaceOf(path);
		if ("task" in target && workspace.projectDir !== target.task.project)
			throw new Error(
				`${path} is not a checkout of ${projectLabel(target.task.project)}, which ${target.task.name} belongs to`,
			);
		return { kind: "checkout", workspace };
	}
	const main = target.main && existsSync(target.main) ? target.main : undefined;
	const git = main ? checkoutsOf(main).length > 0 : false;
	if ("task" in target) {
		if (!main || !git)
			throw new Error(
				`${target.task.name} belongs to ${projectLabel(target.task.project)}, outside git, so it starts in its folder${main ? `, ${main}` : ""}`,
			);
		const branch = target.task.branches[0] ?? target.task.name;
		return worktreePlan(main, path, branch, target.task.project);
	}
	if (main && git && target.project) return worktreePlan(main, path, target.name, target.project);
	return { kind: "folder", path };
}

function worktreePlan(main: string, path: string, branch: string, project: string): StartPlan {
	const existing = !!gitOk(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
	return { kind: "worktree", main, path, branch, existing, base: defaultBranch(main), project };
}

function gitOk(cwd: string, args: string[]): boolean {
	return (
		spawnSync("git", ["-C", cwd, ...args], { stdio: "ignore", env: withoutRepositoryVariables(process.env) }).status ===
		0
	);
}

export interface Started {
	/** Whether you are there now, as in Casterm, so the orchestrator closes. */
	there: boolean;
	/** What was started, or outside Casterm the command that starts it. */
	said: string;
}

/** Starts an agent on a task at a path, or on a new task, which it creates first; throws saying why it cannot. */
export async function startOnTask(
	path: string,
	target: { task: Task; main?: string } | { name: string; goal: string; project?: string; main?: string },
	casterm?: CastermApi,
): Promise<Started> {
	const plan = planStart(path, target);
	let root: string;
	if (plan.kind === "checkout") {
		root = plan.workspace.root;
	} else if (plan.kind === "worktree") {
		root = await makeWorktree(plan);
	} else {
		mkdirSync(plan.path, { recursive: true });
		root = realpathSync.native(plan.path);
		log("sessions", `created the folder ${root} as a new project`);
	}
	const task = "task" in target ? target.task : await newTask(target, root, plan);
	if (plan.kind === "worktree") {
		await changeTask(task.project, task.id, (current) => ({
			...current,
			fresh: withItem(current.fresh, root),
			branches: withItem(current.branches, plan.branch),
		}));
	}
	if (!casterm) return { there: false, said: `Start it with: cd ${shellWord(root)} && castro --task ${task.name}` };
	// The same version on the same Node.
	const castro = [process.execPath, ...process.execArgv, process.argv[1] ?? "castro"];
	await casterm.request("open-session", { path: root, command: [...castro, "--task", task.name] });
	log("sessions", `started an agent on ${task.name} in ${root}`);
	return { there: true, said: `Started an agent on ${task.name}` };
}

async function newTask(target: { name: string; goal: string }, root: string, plan: StartPlan): Promise<Task> {
	const workspace = workspaceOf(root);
	ensureProjectDir(workspace);
	// Created on the branch its checkout is on, unless that is the default branch.
	const current = workspace.git ? currentBranch(root) : undefined;
	const branch =
		plan.kind === "worktree" ? plan.branch : current && current !== defaultBranch(root) ? current : undefined;
	const task = await createTask(workspace.projectDir, {
		name: target.name,
		state: withSections(emptyState(), { goal: target.goal }),
		branch,
	});
	log("sessions", `created the task ${task.name} in ${projectLabel(workspace.projectDir)}`);
	return readTask(workspace.projectDir, task.name) ?? task;
}

/** Makes a worktree for a task, and returns its root. */
async function makeWorktree(plan: Extract<StartPlan, { kind: "worktree" }>): Promise<string> {
	mkdirSync(resolve(plan.path, ".."), { recursive: true });
	const args = plan.existing
		? ["worktree", "add", plan.path, plan.branch]
		: ["worktree", "add", "-b", plan.branch, plan.path, ...(plan.base ? [plan.base] : [])];
	await git(plan.main, args);
	const root = realpathSync.native(plan.path);
	log("sessions", `made the worktree ${root} on ${plan.existing ? "" : "the new branch "}${plan.branch}`);
	return root;
}

function shellWord(text: string): string {
	return /^[\w./~:@+-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

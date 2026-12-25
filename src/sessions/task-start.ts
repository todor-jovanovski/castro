// Starting an agent on a task from the orchestrator, or on a task created there (the spec's "Open sessions and the
// orchestrator"): it asks for the path the agent starts in. An existing checkout of the task's project starts it in a
// new pane of that checkout's herdr workspace, opening one where herdr has none. A path that does not exist becomes,
// for a task of a git project, a worktree there on the task's branch, or on a new branch named after the task, which
// herdr makes and opens as a workspace of its own, and the agent is told it is new; for any other new task, a new
// folder, created with its parents, as a new project whose first task this is. Outside herdr, Castro still creates the
// folder or worktree, then gives the command that starts the agent there.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { CastermApi } from "../casterm/api.ts";
import {
	ensureProjectDir,
	projectLabel,
	projectsDir,
	readProjectFile,
	type Workspace,
	withoutRepositoryVariables,
	workspaceOf,
	workspaceRoot,
} from "../editor/workspace.ts";
import type { HerdrApi, HerdrPane } from "../herdr/api.ts";
import { HERDR_PLUGIN_ID, TASK_AGENT_PANE_ENTRYPOINT } from "../herdr/place.ts";
import { log } from "../log.ts";
import { checkoutsOf, currentBranch, defaultBranch, git } from "../tasks/git.ts";
import { emptyState, withSections } from "../tasks/task-state.ts";
import { changeTask, createTask, openTasks, readTask, type Task, withItem } from "../tasks/tasks.ts";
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
	/** Whether you are there now, as in herdr, so the orchestrator closes. */
	there: boolean;
	said: string;
	/** The command that starts the agent, outside herdr. */
	command?: string;
}

/** Starts an agent on a task at a path, or on a new task, which it creates first; throws saying why it cannot. */
export async function startOnTask(
	path: string,
	target: { task: Task; main?: string } | { name: string; goal: string; project?: string; main?: string },
	herdr: HerdrApi | undefined,
	casterm?: CastermApi,
): Promise<Started> {
	const plan = planStart(path, target);
	let root: string;
	let fresh = false;
	let workspace: string | undefined;
	let rootPane: string | undefined;
	if (plan.kind === "checkout") {
		root = plan.workspace.root;
	} else if (plan.kind === "worktree") {
		const made = await makeWorktree(plan, herdr);
		root = made.root;
		workspace = made.workspace;
		rootPane = made.rootPane;
		fresh = true;
	} else {
		mkdirSync(plan.path, { recursive: true });
		root = realpathSync.native(plan.path);
		log("sessions", `created the folder ${root} as a new project`);
	}
	const task = "task" in target ? target.task : await newTask(target, root, plan);
	if (fresh)
		await changeTask(task.project, task.id, (current) => ({
			...current,
			fresh: withItem(current.fresh, root),
			branches: plan.kind === "worktree" ? withItem(current.branches, plan.branch) : current.branches,
		}));
	const command = `cd ${shellWord(root)} && castro --task ${task.name}`;
	if (casterm) {
		// The same version on the same Node.
		const castro = [process.execPath, ...process.execArgv, process.argv[1] ?? "castro"];
		await casterm.request("open-session", { path: root, command: [...castro, "--task", task.name] });
		log("sessions", `started an agent on ${task.name} in ${root}, in Casterm`);
		return { there: true, said: `Started an agent on ${task.name}` };
	}
	if (!herdr) return { there: false, said: `Start it with: ${command}`, command };
	workspace ??= await herdrWorkspaceFor(herdr, root);
	if (!workspace) {
		const created = await herdr.request<{ workspace: { workspace_id: string }; root_pane: HerdrPane }>(
			"workspace.create",
			{
				cwd: root,
				label: basename(root),
				focus: true,
			},
		);
		workspace = created.workspace.workspace_id;
		rootPane = created.root_pane.pane_id;
	}
	const opened = await herdr.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", {
		plugin_id: HERDR_PLUGIN_ID,
		entrypoint: TASK_AGENT_PANE_ENTRYPOINT,
		cwd: root,
		focus: true,
		placement: "tab",
		workspace_id: workspace,
		env: { CASTRO_TASK: task.name },
	});
	await herdr.request("tab.rename", { tab_id: opened.plugin_pane.pane.tab_id, label: task.name });
	// A workspace herdr just made for it holds only an empty shell, which the agent takes the place of.
	if (rootPane) await herdr.request("pane.close", { pane_id: rootPane }).catch(() => undefined);
	await herdr.request("pane.focus", { pane_id: opened.plugin_pane.pane.pane_id });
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

/** Makes a worktree for a task: through herdr, which opens it as a workspace, or through git outside herdr. */
async function makeWorktree(
	plan: Extract<StartPlan, { kind: "worktree" }>,
	herdr: HerdrApi | undefined,
): Promise<{ root: string; workspace?: string; rootPane?: string }> {
	mkdirSync(resolve(plan.path, ".."), { recursive: true });
	if (herdr && !plan.existing) {
		const made = await herdr.request<{
			workspace: { workspace_id: string };
			root_pane: HerdrPane;
			worktree: { path: string };
		}>("worktree.create", {
			cwd: plan.main,
			branch: plan.branch,
			base: plan.base ?? null,
			path: plan.path,
			label: basename(plan.path),
			focus: true,
		});
		log("sessions", `herdr made the worktree ${made.worktree.path} on the new branch ${plan.branch}`);
		return {
			root: realpathSync.native(made.worktree.path),
			workspace: made.workspace.workspace_id,
			rootPane: made.root_pane.pane_id,
		};
	}
	const args = plan.existing
		? ["worktree", "add", plan.path, plan.branch]
		: ["worktree", "add", "-b", plan.branch, plan.path, ...(plan.base ? [plan.base] : [])];
	await git(plan.main, args);
	const root = realpathSync.native(plan.path);
	log("sessions", `made the worktree ${root} on ${plan.existing ? "" : "the new branch "}${plan.branch}`);
	if (!herdr) return { root };
	const opened = await herdr.request<{ workspace: { workspace_id: string }; root_pane: HerdrPane }>("worktree.open", {
		cwd: plan.main,
		path: root,
		label: basename(root),
		focus: true,
	});
	return { root, workspace: opened.workspace.workspace_id, rootPane: opened.root_pane.pane_id };
}

/** The herdr workspace showing a checkout: the one a pane in it works in. */
async function herdrWorkspaceFor(herdr: HerdrApi, root: string): Promise<string | undefined> {
	for (const pane of await herdr.panes()) {
		if (pane.cwd && checkoutOf(pane.cwd) === root) return pane.workspace_id;
	}
	return undefined;
}

function checkoutOf(folder: string): string | undefined {
	try {
		return workspaceRoot(folder);
	} catch {
		return undefined;
	}
}

function shellWord(text: string): string {
	return /^[\w./~:@+-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

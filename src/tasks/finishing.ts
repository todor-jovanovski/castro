// Finishing a task (the spec's "Tasks and sessions"): what its dialog offers to delete, the task's local branches and
// the worktrees made for it, each ticked only when nothing would be lost, and deleting what you ticked. A branch is
// safe to delete when its work reached the default branch, as git's history or its pull request shows, with no
// commits since; a worktree when it has no uncommitted or untracked changes and no other open session works in it. A
// checkout on a branch to delete moves to the default branch first, brought up to date, only when it has no changes.
// Remote branches are left alone, since deleting one means pushing; stale remote-tracking ones are pruned.
import { spawn } from "node:child_process";
import { withoutRepositoryVariables } from "../editor/workspace.ts";
import type { HerdrApi } from "../herdr/api.ts";
import { log } from "../log.ts";
import type { OpenSessionRecord } from "../sessions/open-sessions.ts";
import { branchLoss, type Checkout, checkoutsOf, defaultBranch, git, uncommitted } from "./git.ts";
import type { Task } from "./tasks.ts";

export interface DeleteChoice {
	kind: "branch" | "worktree";
	/** The branch's name, or the worktree's path. */
	target: string;
	/** Whether it starts ticked: only when nothing would be lost. */
	ticked: boolean;
	/** What deleting it would lose, or why it cannot go now. */
	loss?: string;
	/** What else happens, as a checkout moving to the default branch first. */
	note?: string;
}

export interface FinishingPlan {
	/** The project's main checkout, from which git is asked. */
	main: string;
	base?: string;
	choices: DeleteChoice[];
}

export interface FinishingPlace {
	/** The workspace the finishing session runs in. */
	here: string;
	/** The open sessions, to tell a worktree another one works in. */
	sessions: readonly OpenSessionRecord[];
	pid: number;
}

/** What finishing a task offers to delete, with what each would lose. */
export async function finishingPlan(task: Task, main: string, place: FinishingPlace): Promise<FinishingPlan> {
	const base = defaultBranch(main);
	const checkouts = checkoutsOf(main);
	const choices: DeleteChoice[] = [];
	const worktrees = checkouts.filter(
		(checkout) =>
			!checkout.main &&
			((checkout.branch && task.branches.includes(checkout.branch)) || task.fresh.includes(checkout.path)),
	);
	for (const worktree of worktrees) {
		const others = place.sessions.filter((record) => record.workspace === worktree.path && record.pid !== place.pid);
		const changes = await uncommitted(worktree.path).catch((error: Error) => error.message);
		const loss = changes ?? (others.length > 0 ? "another open session works in it" : undefined);
		choices.push({
			kind: "worktree",
			target: worktree.path,
			ticked: !loss,
			loss,
			note: worktree.path === place.here ? "removed once this session quits" : undefined,
		});
	}
	for (const branch of task.branches) {
		if (
			branch === base ||
			!(await git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => ""))
		)
			continue;
		const loss = base ? await branchLoss(main, branch, base) : "the project has no default branch to check it against";
		const holder = checkouts.find((checkout) => checkout.branch === branch);
		const blocked = holder && !worktrees.includes(holder) ? await holderProblem(holder, base) : undefined;
		choices.push({
			kind: "branch",
			target: branch,
			ticked: !loss && !blocked,
			loss: loss ?? blocked,
			note: holder && !worktrees.includes(holder) && !blocked ? `${holder.path} moves to ${base} first` : undefined,
		});
	}
	return { main, base, choices };
}

/** Why a checkout holding a branch cannot move to the default branch, if it cannot. */
async function holderProblem(holder: Checkout, base: string | undefined): Promise<string | undefined> {
	if (!base) return `${holder.path} has it checked out`;
	const changes = await uncommitted(holder.path).catch((error: Error) => error.message);
	return changes ? `${holder.path} has it checked out, with ${changes}` : undefined;
}

export interface FinishingOutcome {
	/** What was done, or failed, one line each. */
	said: string[];
	/** What waits until the finishing session quits: the worktree it runs in, and the branch that worktree holds. */
	afterQuit?: { worktree: string; branch?: string };
}

/** Deletes what was ticked: worktrees first, which frees their branches, then branches, then prunes. */
export async function applyFinishing(
	plan: FinishingPlan,
	ticked: readonly DeleteChoice[],
	here: string,
	herdr: HerdrApi | undefined,
): Promise<FinishingOutcome> {
	const said: string[] = [];
	let afterQuit: FinishingOutcome["afterQuit"];
	const checkouts = checkoutsOf(plan.main);
	for (const choice of ticked.filter((choice) => choice.kind === "worktree")) {
		if (choice.target === here) {
			afterQuit = { worktree: choice.target };
			said.push(`The worktree ${choice.target} goes once this session quits`);
			continue;
		}
		try {
			await removeWorktree(plan.main, choice.target, herdr);
			said.push(`Removed the worktree ${choice.target}`);
		} catch (error) {
			said.push(`Could not remove the worktree ${choice.target}: ${(error as Error).message}`);
		}
	}
	let deleted = 0;
	for (const choice of ticked.filter((choice) => choice.kind === "branch")) {
		const branch = choice.target;
		const holder = checkouts.find((checkout) => checkout.branch === branch);
		if (holder && afterQuit && holder.path === afterQuit.worktree) {
			afterQuit.branch = branch;
			continue;
		}
		try {
			if (holder && !ticked.some((other) => other.kind === "worktree" && other.target === holder.path)) {
				said.push(...(await moveToBase(holder.path, plan.base)));
			}
			await git(plan.main, ["branch", "-D", branch]);
			deleted++;
			said.push(`Deleted the branch ${branch}`);
		} catch (error) {
			said.push(`Could not delete the branch ${branch}: ${(error as Error).message}`);
		}
	}
	if (deleted > 0) await git(plan.main, ["remote", "prune", "origin"]).catch(() => undefined);
	for (const line of said) log("tasks", line);
	return { said, afterQuit };
}

/** Moves a checkout to the default branch, brought up to date when it follows one. */
async function moveToBase(path: string, base: string | undefined): Promise<string[]> {
	if (!base) throw new Error(`${path} has it checked out`);
	if (await uncommitted(path)) throw new Error(`${path} has uncommitted changes`);
	await git(path, ["switch", base]);
	const said = [`Moved ${path} to ${base}`];
	// Only a branch that follows a remote one has anything to be brought up to date with.
	const upstream = await git(path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).catch(
		() => undefined,
	);
	if (!upstream) return said;
	try {
		await git(path, ["pull", "--ff-only", "--quiet"], 60_000);
		said.push(`Brought ${base} up to date with ${upstream}`);
	} catch (error) {
		said.push(`Could not bring ${base} up to date with ${upstream}: ${(error as Error).message.split("\n")[0]}`);
	}
	return said;
}

/** Removes a worktree through herdr when herdr shows it as a workspace, which closes it, and through git otherwise. */
async function removeWorktree(main: string, path: string, herdr: HerdrApi | undefined): Promise<void> {
	const workspace = herdr ? await herdrWorkspaceOf(herdr, path) : undefined;
	if (herdr && workspace) await herdr.request("worktree.remove", { workspace_id: workspace });
	else await git(main, ["worktree", "remove", path]);
}

async function herdrWorkspaceOf(herdr: HerdrApi, path: string): Promise<string | undefined> {
	try {
		const { workspaces } = await herdr.request<{
			workspaces: { workspace_id: string; worktree?: { checkout_path: string } | null }[];
		}>("workspace.list");
		return workspaces.find((workspace) => workspace.worktree?.checkout_path === path)?.workspace_id;
	} catch {
		return undefined;
	}
}

/**
 * Removes the worktree a session runs in once its agent has quit, and then the branch it held: a detached shell waits
 * for the agent's pid to go, so the pane and everything in it close first. herdr removes it when it shows it as a
 * workspace, which closes that workspace too.
 */
export async function removeAfterQuit(
	main: string,
	worktree: { worktree: string; branch?: string },
	pid: number,
	herdr: { api: HerdrApi; bin: string } | undefined,
): Promise<void> {
	const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
	const workspace = herdr ? await herdrWorkspaceOf(herdr.api, worktree.worktree) : undefined;
	const remove =
		herdr && workspace
			? `${quote(herdr.bin)} worktree remove --workspace ${quote(workspace)}`
			: `git -C ${quote(main)} worktree remove ${quote(worktree.worktree)}`;
	const branch = worktree.branch ? ` && git -C ${quote(main)} branch -D ${quote(worktree.branch)}` : "";
	const script = `while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; ${remove}${branch}`;
	const child = spawn("/bin/sh", ["-c", script], {
		detached: true,
		stdio: "ignore",
		env: withoutRepositoryVariables(process.env),
	});
	child.unref();
	log("tasks", `the worktree ${worktree.worktree} goes once pid ${pid} quits`);
}

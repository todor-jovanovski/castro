// What tasks ask of git: the branch a checkout is on, read from its HEAD file so asking costs no process, the project's
// default branch, a project's checkouts, and what finishing a task needs to tell what deleting a branch or a worktree
// would lose.
import { execFile, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { promisify } from "node:util";
import { withoutRepositoryVariables } from "../editor/workspace.ts";

const execFileAsync = promisify(execFile);

function gitSync(cwd: string, args: string[]): string | undefined {
	const result = spawnSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		env: withoutRepositoryVariables(process.env),
	});
	const output = result.stdout?.trim();
	return result.status === 0 && output ? output : undefined;
}

/** Runs git, resolving with what it printed, or rejecting with what it said went wrong. */
export async function git(cwd: string, args: string[], timeoutMs = 30_000): Promise<string> {
	try {
		const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
			env: { ...withoutRepositoryVariables(process.env), GIT_TERMINAL_PROMPT: "0" },
			timeout: timeoutMs,
		});
		return stdout.trim();
	} catch (error) {
		const failed = error as { stderr?: string; message: string };
		throw new Error(failed.stderr?.trim() || failed.message);
	}
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
	try {
		await git(cwd, args);
		return true;
	} catch {
		return false;
	}
}

/** The file that says which branch a checkout is on, or undefined outside git. */
export function headFile(root: string): string | undefined {
	return gitSync(root, ["rev-parse", "--path-format=absolute", "--git-path", "HEAD"]);
}

/** The branch a HEAD file names, or undefined for a detached HEAD or a file that cannot be read. */
export function branchOf(head: string): string | undefined {
	try {
		return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(head, "utf8"))?.[1]?.trim();
	} catch {
		return undefined;
	}
}

export function currentBranch(root: string): string | undefined {
	const head = headFile(root);
	return head ? branchOf(head) : undefined;
}

/** The project's default branch: the one origin's HEAD names, or else main or master, as the checkout has them. */
export function defaultBranch(root: string): string | undefined {
	const remote = gitSync(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
	if (remote) return remote.replace(/^origin\//, "");
	for (const name of ["main", "master"]) {
		if (gitSync(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) return name;
	}
	return gitSync(root, ["config", "--get", "init.defaultBranch"]);
}

export interface Checkout {
	/** As macOS keeps it on disk. */
	path: string;
	branch?: string;
	/** Whether it is the main checkout, rather than a worktree. */
	main: boolean;
}

/** A project's checkouts, its main checkout first, from any of them. */
export function checkoutsOf(root: string): Checkout[] {
	const listed = gitSync(root, ["worktree", "list", "--porcelain"]);
	if (!listed) return [];
	const checkouts: Checkout[] = [];
	for (const block of listed.split("\n\n")) {
		const path = /^worktree (.+)$/m.exec(block)?.[1];
		if (!path || /^bare$/m.test(block) || /^prunable/m.test(block)) continue;
		const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
		checkouts.push({ path: realPath(path), branch, main: checkouts.length === 0 });
	}
	return checkouts;
}

function realPath(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}

/** What a checkout has that git has not committed, in a few words, or undefined if it has nothing. */
export async function uncommitted(path: string): Promise<string | undefined> {
	const status = await git(path, ["status", "--porcelain", "--untracked-files=normal"]);
	if (!status) return undefined;
	const lines = status.split("\n");
	const untracked = lines.filter((line) => line.startsWith("??")).length;
	const changed = lines.length - untracked;
	return [
		changed && `${changed} uncommitted ${changed === 1 ? "change" : "changes"}`,
		untracked && `${untracked} untracked`,
	]
		.filter(Boolean)
		.join(" and ");
}

/** What deleting a local branch would lose, or undefined if its work reached the default branch with nothing since. */
export async function branchLoss(root: string, branch: string, base: string): Promise<string | undefined> {
	const tip = await git(root, ["rev-parse", `refs/heads/${branch}`]).catch(() => undefined);
	if (!tip) return undefined;
	for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
		if (await gitOk(root, ["merge-base", "--is-ancestor", tip, ref])) return undefined;
	}
	// A project that squash-merges leaves no trace of the branch in git's history, but its pull request knows its tip.
	const merged = await mergedPullRequest(root, branch);
	if (merged) {
		if (merged.head === tip) return undefined;
		const since = await git(root, ["rev-list", "--count", `${merged.head}..${tip}`]).catch(() => undefined);
		return since ? `${commits(since)} since #${merged.number} merged` : `commits since #${merged.number} merged`;
	}
	const ahead = await git(root, ["rev-list", "--count", `refs/heads/${base}..${tip}`]).catch(() => undefined);
	return ahead && ahead !== "0" ? `${commits(ahead)} not on ${base}` : "commits not on the default branch";
}

function commits(count: string): string {
	return `${count} ${count === "1" ? "commit" : "commits"}`;
}

/** The merged pull request whose head was a branch, as GitHub's CLI tells, if it is installed and signed in. */
async function mergedPullRequest(root: string, branch: string): Promise<{ number: number; head: string } | undefined> {
	try {
		const { stdout } = await execFileAsync(
			"gh",
			["pr", "list", "--head", branch, "--state", "merged", "--json", "number,headRefOid", "--limit", "1"],
			{ cwd: root, env: withoutRepositoryVariables(process.env), timeout: 15_000 },
		);
		const [found] = JSON.parse(stdout) as { number: number; headRefOid: string }[];
		return found && { number: found.number, head: found.headRefOid };
	} catch {
		return undefined;
	}
}

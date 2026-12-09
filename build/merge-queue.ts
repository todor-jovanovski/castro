// node build/merge-queue.ts: moves the queue of pull requests that merge themselves once CI passes (ADR-0021).
// The rule on main has CI pass on a branch up to date with main, so each merge leaves the others behind. This brings the
// oldest of them up to date, one at a time, as Castro's GitHub App, whose push starts CI on it, while none up to date
// is still being tested; and it runs CI's jobs again that GitHub cancelled, as when it found no runner for them.
// merge-queue.yml runs it after each push to main, after each CI run on the repository's own branches, and hourly.
// It uses Node's built-ins alone, and gh with the App's token.
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export interface QueuedPullRequest {
	number: number;
	createdAt: string;
	headRefOid: string;
}

export interface Check {
	name: string;
	/** gh's summary of its state: pass, fail, pending, skipping or cancel. */
	bucket: string;
	link: string;
	completedAt: string;
}

/** What the queue reads and does on GitHub. */
export interface QueueGithub {
	/** Open pull requests from this repository's own branches into main with auto-merge on, drafts left out. */
	queued(): QueuedPullRequest[];
	/** Whether main has commits the pull request's head lacks. */
	behind(pull: QueuedPullRequest): boolean;
	/** Its required checks, or undefined while none is reported. */
	requiredChecks(pull: QueuedPullRequest): Check[] | undefined;
	committedAt(commit: string): Date;
	rerunFailedJobs(run: string): void;
	/** Merges main into its branch; throws why GitHub refused. */
	updateBranch(pull: QueuedPullRequest): void;
}

const HOUR_MS = 60 * 60 * 1000;
export const MERGE_POLL_MS = 15_000;
export const MERGE_WAIT_MS = 3 * 60_000;

/** What one step of the queue did. */
export interface QueueStep {
	said: string;
	/** The pull request that passed, which the queue waits on to merge itself. */
	merging?: number;
}

/**
 * Moves the queue, and while a pull request that passed holds it, waits for its merge, a few minutes at most, to move
 * the queue on after it: a merge that auto-merge makes with a workflow's own token, as Dependabot's are, starts no
 * workflow, and GitHub runs the hourly schedule only now and then.
 */
export async function advanceQueueThroughMerges(
	github: QueueGithub,
	report: (said: string) => void,
	sleep: (ms: number) => Promise<void>,
	clock: () => Date = () => new Date(),
): Promise<void> {
	let step = advanceQueue(github, clock());
	report(step.said);
	for (let waited = 0; step.merging !== undefined && waited < MERGE_WAIT_MS; waited += MERGE_POLL_MS) {
		await sleep(MERGE_POLL_MS);
		const next = advanceQueue(github, clock());
		if (next.said !== step.said) report(next.said);
		step = next;
	}
}

/** Moves the queue one step, and says what it did. */
export function advanceQueue(github: QueueGithub, now: Date = new Date()): QueueStep {
	const queued = github.queued().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
	const behind = new Set(queued.filter((pull) => github.behind(pull)).map((pull) => pull.number));
	for (const pull of queued.filter((candidate) => !behind.has(candidate.number))) {
		const holding = holds(github, pull, now);
		if (holding) return holding;
	}
	for (const pull of queued.filter((candidate) => behind.has(candidate.number))) {
		try {
			github.updateBranch(pull);
			return { said: `Brought #${pull.number} up to date with main; CI runs on it now.` };
		} catch (error) {
			// As when main changed a workflow since, which the App may not write, or the branch conflicts with main: it
			// waits for you, or for Dependabot to rebase its own, while the queue goes on with the next.
			console.error(`Could not bring #${pull.number} up to date with main: ${(error as Error).message}`);
		}
	}
	return { said: "No pull request waits to be brought up to date with main." };
}

/**
 * What an up-to-date pull request holds the queue for, if anything: CI about to start or running on it, jobs GitHub
 * cancelled, which run again, or a pass auto-merge acts on; one that failed, or that CI never came to, holds nothing.
 */
function holds(github: QueueGithub, pull: QueuedPullRequest, now: Date): QueueStep | undefined {
	const checks = github.requiredChecks(pull);
	if (!checks) {
		if (now.getTime() - github.committedAt(pull.headRefOid).getTime() < HOUR_MS) {
			return { said: `#${pull.number} waits for CI to start; the queue waits for it.` };
		}
		return undefined;
	}
	if (checks.some((check) => check.bucket === "pending")) {
		return { said: `#${pull.number} is being tested; the queue waits.` };
	}
	const cancelled = checks.filter((check) => check.bucket === "cancel");
	if (cancelled.length > 0) {
		const runs = [...new Set(cancelled.map((check) => /\/actions\/runs\/(\d+)\//.exec(check.link)?.[1]))];
		for (const run of runs.filter((id): id is string => id !== undefined)) github.rerunFailedJobs(run);
		return { said: `Ran #${pull.number}'s cancelled jobs again: ${cancelled.map((check) => check.name).join(", ")}.` };
	}
	const passed = checks.every((check) => check.bucket === "pass" || check.bucket === "skipping");
	const latest = Math.max(...checks.map((check) => Date.parse(check.completedAt) || 0));
	if (passed && now.getTime() - latest < HOUR_MS) {
		return { said: `#${pull.number} passed and merges itself.`, merging: pull.number };
	}
	return undefined;
}

/** GitHub through gh, signed in with the App's token. */
function ghGithub(): QueueGithub {
	return {
		queued: () =>
			gh<(QueuedPullRequest & { autoMergeRequest: unknown; isDraft: boolean; isCrossRepository: boolean })[]>(
				"pr",
				"list",
				"--state",
				"open",
				"--base",
				"main",
				"--limit",
				"100",
				"--json",
				"number,createdAt,headRefOid,autoMergeRequest,isDraft,isCrossRepository",
			).filter((pull) => pull.autoMergeRequest && !pull.isDraft && !pull.isCrossRepository),
		behind: (pull) =>
			gh<{ behind_by: number }>("api", `repos/{owner}/{repo}/compare/main...${pull.headRefOid}`).behind_by > 0,
		requiredChecks: (pull) => {
			const result = run("gh", [
				"pr",
				"checks",
				String(pull.number),
				"--required",
				"--json",
				"name,bucket,link,completedAt",
			]);
			// gh exits with 8 while checks are pending, and with 1 when none is reported yet.
			if (result.status === 0 || result.status === 8) return JSON.parse(result.stdout) as Check[];
			if (/no required checks reported/i.test(result.stderr + result.stdout)) return undefined;
			throw new Error(`gh pr checks failed: ${result.stderr.trim()}`);
		},
		committedAt: (commit) =>
			new Date(
				gh<{ commit: { committer: { date: string } } }>("api", `repos/{owner}/{repo}/commits/${commit}`).commit
					.committer.date,
			),
		rerunFailedJobs: (id) => {
			ghText("run", "rerun", id, "--failed");
		},
		updateBranch: (pull) => {
			ghText("pr", "update-branch", String(pull.number));
		},
	};
}

function run(command: string, args: string[]) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.error) throw result.error;
	return result;
}

function ghText(...args: string[]): string {
	const result = run("gh", args);
	if (result.status !== 0) throw new Error(result.stderr.trim() || `gh ${args.slice(0, 2).join(" ")} failed`);
	return result.stdout;
}

function gh<T>(...args: string[]): T {
	return JSON.parse(ghText(...args)) as T;
}

if (import.meta.main) {
	await advanceQueueThroughMerges(ghGithub(), console.log, (ms) => sleep(ms));
}

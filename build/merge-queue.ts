// node build/merge-queue.ts: moves the queue of pull requests that merge themselves once CI passes (ADR-0021).
// The rule on main has CI pass on a branch up to date with main, so each merge leaves the others behind. This brings the
// oldest of them up to date, one at a time, as Castro's GitHub App, whose push starts CI on it, while none up to date
// is still being tested. It also runs again the jobs GitHub cancelled because no runner took them, a pull request's,
// main's last CI run's and the last release's, so a release publishes and main passes once a runner is found; a job
// that failed, timed out or that someone cancelled leaves its run failed. And it turns auto-merge off and on again on a
// pull request that passed minutes ago without merging, since GitHub's auto-merge now and then never acts on a pass.
// merge-queue.yml runs it after each push to main, after each CI and release run, and hourly.
// It uses Node's built-ins alone, and gh with the App's token.
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export interface QueuedPullRequest {
	number: number;
	createdAt: string;
	headRefOid: string;
	/** When auto-merge was last turned on. */
	autoMergeEnabledAt?: string;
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
	/** The last run of CI for a push to main, and the last run of the Release workflow. */
	watchedRuns(): WatchedRun[];
	/** The jobs of a run's latest attempt. */
	jobs(run: string): Job[];
	/** What a job's annotations say. */
	annotations(job: number): string[];
	rerunFailedJobs(run: string): void;
	/** Merges main into its branch; throws why GitHub refused. */
	updateBranch(pull: QueuedPullRequest): void;
	/** Turns its auto-merge off and on again, which merges it at once when it can; throws why it could not. */
	renewAutoMerge(pull: QueuedPullRequest): void;
}

export interface WatchedRun {
	id: string;
	/** What it is, as "CI on main" or "the release of v0.4.0". */
	name: string;
	completed: boolean;
}

export interface Job {
	id: number;
	name: string;
	/** As GitHub gives it: success, failure, cancelled, skipped and the like, or null while it is to run. */
	conclusion: string | null;
	/** The runner that took it, empty if none did. */
	runnerName: string;
	steps: number;
	/** The attempt of its run it belongs to. */
	attempt: number;
}

/** The attempts a run gets at most, a job that finds no runner taking about 15 minutes to be cancelled. */
export const MAX_ATTEMPTS = 10;

const HOUR_MS = 60 * 60 * 1000;
/** How long after a pass auto-merge has to merge a pull request, which it does in seconds when it acts. */
export const AUTO_MERGE_GRACE_MS = 2 * 60_000;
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
	for (const said of rerunWatchedRuns(github)) report(said);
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

/** Runs again the jobs of main's last CI run and of the last release that GitHub cancelled because no runner took them. */
export function rerunWatchedRuns(github: QueueGithub): string[] {
	const said: string[] = [];
	for (const run of github.watchedRuns().filter((watched) => watched.completed)) {
		try {
			const outcome = outcomeOf(github, run.id);
			if (outcome.kind !== "runnerless") continue;
			if (outcome.attempt >= MAX_ATTEMPTS) {
				said.push(`No runner took ${run.name}'s jobs in ${outcome.attempt} attempts; running them again is yours.`);
				continue;
			}
			github.rerunFailedJobs(run.id);
			said.push(`Ran ${run.name}'s jobs again that no runner took: ${outcome.jobs.join(", ")}.`);
		} catch (error) {
			// As when GitHub refuses to run it again: the next watched run and the queue of pull requests go on.
			console.error(`Could not run ${run.name}'s jobs again: ${(error as Error).message}`);
		}
	}
	return said;
}

/**
 * What became of a run's latest attempt: jobs still to run, none that did not pass, some GitHub cancelled because no
 * runner took them and none else, or ones that failed, timed out or that someone cancelled.
 */
type Outcome =
	| { kind: "unfinished" }
	| { kind: "passed" }
	| { kind: "runnerless"; jobs: string[]; attempt: number }
	| { kind: "failed" };

const PASSED = new Set(["success", "skipped", "neutral"]);

function outcomeOf(github: QueueGithub, run: string): Outcome {
	const jobs = github.jobs(run);
	if (jobs.some((job) => job.conclusion === null)) return { kind: "unfinished" };
	const notPassed = jobs.filter((job) => !PASSED.has(job.conclusion as string));
	if (notPassed.length === 0) return { kind: "passed" };
	if (!notPassed.every((job) => foundNoRunner(github, job))) return { kind: "failed" };
	return {
		kind: "runnerless",
		jobs: notPassed.map((job) => job.name),
		attempt: Math.max(...jobs.map((job) => job.attempt)),
	};
}

/** Whether GitHub cancelled a job because no runner took it: none did, it ran no step, and GitHub says so. */
function foundNoRunner(github: QueueGithub, job: Job): boolean {
	return (
		job.conclusion === "cancelled" &&
		job.runnerName === "" &&
		job.steps === 0 &&
		github.annotations(job.id).some((message) => /\bnot acquired by Runner\b/i.test(message))
	);
}

/**
 * What an up-to-date pull request holds the queue for, if anything: CI about to start or running on it, jobs no runner
 * took, which run again, or a pass auto-merge acts on, renewed when it did not act on it; one that failed, or that CI
 * never came to, holds nothing.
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
		const ranAgain: string[] = [];
		for (const run of runs.filter((id): id is string => id !== undefined)) {
			const outcome = outcomeOf(github, run);
			if (outcome.kind === "unfinished") return { said: `#${pull.number} is being tested; the queue waits.` };
			if (outcome.kind !== "runnerless" || outcome.attempt >= MAX_ATTEMPTS) continue;
			github.rerunFailedJobs(run);
			ranAgain.push(...outcome.jobs);
		}
		if (ranAgain.length === 0) return undefined;
		return { said: `Ran #${pull.number}'s jobs again that no runner took: ${ranAgain.join(", ")}.` };
	}
	if (!checks.every((check) => check.bucket === "pass" || check.bucket === "skipping")) return undefined;
	const latest = Math.max(...checks.map((check) => Date.parse(check.completedAt) || 0));
	const since = now.getTime() - latest;
	// Renewed once a pass, since renewing makes auto-merge newer than the pass.
	if (since >= AUTO_MERGE_GRACE_MS && Date.parse(pull.autoMergeEnabledAt ?? "") < latest) {
		const passed = `#${pull.number} passed ${Math.round(since / 60_000)} minutes ago, but auto-merge did not merge it`;
		try {
			github.renewAutoMerge(pull);
			return { said: `${passed}; turned auto-merge off and on again, which merges it.`, merging: pull.number };
		} catch (error) {
			// It holds the queue as any pass does, for an hour at most.
			console.error(`${passed}, and turning auto-merge off and on again failed: ${(error as Error).message}`);
		}
	}
	if (since < HOUR_MS) return { said: `#${pull.number} passed and merges itself.`, merging: pull.number };
	return undefined;
}

/** GitHub through gh, signed in with the App's token. */
function ghGithub(): QueueGithub {
	return {
		queued: () =>
			gh<
				(QueuedPullRequest & {
					autoMergeRequest: { enabledAt: string } | null;
					isDraft: boolean;
					isCrossRepository: boolean;
				})[]
			>(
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
			)
				.filter((pull) => pull.autoMergeRequest && !pull.isDraft && !pull.isCrossRepository)
				.map(({ number, createdAt, headRefOid, autoMergeRequest }) => ({
					number,
					createdAt,
					headRefOid,
					autoMergeEnabledAt: autoMergeRequest?.enabledAt,
				})),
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
		watchedRuns: () => [
			...lastRun("ci.yml", "--branch", "main", "--event", "push").map((run) => ({ ...run, name: "CI on main" })),
			...lastRun("release.yml").map((run) => ({ ...run, name: `the release of ${run.headBranch}` })),
		],
		jobs: (run) =>
			gh<{ jobs: GithubJob[] }>("api", `repos/{owner}/{repo}/actions/runs/${run}/jobs?per_page=100`).jobs.map(
				(job) => ({
					id: job.id,
					name: job.name,
					conclusion: job.conclusion,
					runnerName: job.runner_name ?? "",
					steps: job.steps?.length ?? 0,
					attempt: job.run_attempt,
				}),
			),
		annotations: (job) =>
			gh<{ message: string }[]>("api", `repos/{owner}/{repo}/check-runs/${job}/annotations`).map(
				(annotation) => annotation.message,
			),
		rerunFailedJobs: (id) => {
			ghText("run", "rerun", id, "--failed");
		},
		updateBranch: (pull) => {
			ghText("pr", "update-branch", String(pull.number));
		},
		renewAutoMerge: (pull) => {
			const number = String(pull.number);
			const { files } = gh<{ files: { path: string }[] }>("pr", "view", number, "--json", "files");
			if (files.some((file) => file.path.startsWith(".github/workflows/"))) {
				throw new Error("it changes a workflow, which the App may not merge; turning it off and on is yours");
			}
			ghText("pr", "merge", number, "--disable-auto");
			try {
				ghText("pr", "merge", number, "--auto", "--merge");
			} catch (error) {
				throw new Error(`auto-merge is off now, and turning it on again is yours: ${(error as Error).message}`);
			}
		},
	};
}

interface GithubJob {
	id: number;
	name: string;
	conclusion: string | null;
	runner_name: string | null;
	steps?: unknown[];
	run_attempt: number;
}

/** A workflow's last run, of those the filters pick, if it has one. */
function lastRun(workflow: string, ...filters: string[]): { id: string; completed: boolean; headBranch: string }[] {
	return gh<{ databaseId: number; status: string; headBranch: string }[]>(
		"run",
		"list",
		"--workflow",
		workflow,
		...filters,
		"--limit",
		"1",
		"--json",
		"databaseId,status,headBranch",
	).map((run) => ({ id: String(run.databaseId), completed: run.status === "completed", headBranch: run.headBranch }));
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

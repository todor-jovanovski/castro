import { describe, expect, it, vi } from "vitest";
import {
	advanceQueue,
	advanceQueueThroughMerges,
	type Check,
	type Job,
	MAX_ATTEMPTS,
	MERGE_POLL_MS,
	MERGE_WAIT_MS,
	type QueuedPullRequest,
	type QueueGithub,
	type QueueStep,
	rerunWatchedRuns,
	type WatchedRun,
} from "./merge-queue.ts";

const NOW = new Date("2026-12-03T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

interface Pull extends QueuedPullRequest {
	behind?: boolean;
	checks?: Check[];
	committedAt?: string;
	/** Why GitHub refuses to update its branch, if it does. */
	refuses?: string;
	/** Why turning its auto-merge off and on fails, if it does. */
	refusesRenewal?: string;
}

const check = (bucket: string, completedMinutesAgo = 5, run = "100"): Check => ({
	name: `check (${bucket})`,
	bucket,
	link: `https://github.com/todor-jovanovski/castro/actions/runs/${run}/job/1`,
	completedAt: bucket === "pending" ? "0001-01-01T00:00:00Z" : minutesAgo(completedMinutesAgo),
});

const NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts";

/** A job of a run's attempt, as it ended. */
const job = (
	name: string,
	conclusion: string | null,
	rest: Partial<Job> & { annotations?: string[] } = {},
): Job & { annotations?: string[] } => ({
	id: 0,
	name,
	conclusion,
	runnerName: conclusion === "skipped" ? "" : "GitHub Actions 1000002071",
	steps: conclusion === "skipped" ? 0 : 9,
	attempt: 1,
	...rest,
});

/** A job GitHub cancelled because no runner took it. */
const runnerless = (name: string, attempt = 1) =>
	job(name, "cancelled", { runnerName: "", steps: 0, attempt, annotations: [NOT_ACQUIRED] });

interface Runs {
	/** The jobs of each run's latest attempt, by its id. */
	jobs?: Record<string, (Job & { annotations?: string[] })[]>;
	watched?: WatchedRun[];
	/** The runs GitHub refuses to run again, with why. */
	refusesRerun?: Record<string, string>;
}

/** GitHub with these pull requests in the queue and these runs, recording what the queue does. */
function github(pulls: Pull[], runs: Runs = {}): QueueGithub & { did: string[] } {
	const did: string[] = [];
	const find = (pull: QueuedPullRequest) => pulls.find((candidate) => candidate.number === pull.number) as Pull;
	const jobs = Object.values(runs.jobs ?? {})
		.flat()
		.map((each, index) => Object.assign(each, { id: index + 1 }));
	return {
		did,
		queued: () =>
			pulls.map(({ number, createdAt, headRefOid, autoMergeEnabledAt }) => ({
				number,
				createdAt,
				headRefOid,
				autoMergeEnabledAt,
			})),
		behind: (pull) => find(pull).behind ?? false,
		requiredChecks: (pull) => find(pull).checks,
		committedAt: (commit) => new Date(pulls.find((pull) => pull.headRefOid === commit)?.committedAt ?? minutesAgo(600)),
		watchedRuns: () => runs.watched ?? [],
		jobs: (run) => runs.jobs?.[run] ?? [],
		annotations: (id) => jobs.find((each) => each.id === id)?.annotations ?? [],
		rerunFailedJobs: (run) => {
			const refusal = runs.refusesRerun?.[run];
			if (refusal) throw new Error(refusal);
			did.push(`rerun ${run}`);
		},
		updateBranch: (pull) => {
			const refusal = find(pull).refuses;
			if (refusal) throw new Error(refusal);
			did.push(`update #${pull.number}`);
		},
		renewAutoMerge: (pull) => {
			const refusal = find(pull).refusesRenewal;
			if (refusal) throw new Error(refusal);
			did.push(`renew #${pull.number}`);
		},
	};
}

const pull = (number: number, createdMinutesAgo: number, rest: Partial<Pull> = {}): Pull => ({
	number,
	createdAt: minutesAgo(createdMinutesAgo),
	headRefOid: `head${number}`,
	...rest,
});

describe("the merge queue", () => {
	it("brings the oldest pull request behind main up to date while none up to date is being tested", () => {
		const queue = github([pull(3, 10, { behind: true }), pull(2, 30, { behind: true }), pull(4, 5)]);
		queue.requiredChecks = () => [check("fail")];
		expect(advanceQueue(queue, NOW).said).toBe("Brought #2 up to date with main; CI runs on it now.");
		expect(queue.did).toEqual(["update #2"]);
	});

	it("waits for one being tested, about to be tested or about to merge", () => {
		for (const [checks, step] of [
			[[check("pass"), check("pending")], { said: "#5 is being tested; the queue waits." }],
			[undefined, { said: "#5 waits for CI to start; the queue waits for it." }],
			[[check("pass"), check("skipping")], { said: "#5 passed and merges itself.", merging: 5 }],
		] as const) {
			const queue = github([
				pull(1, 60, { behind: true }),
				pull(5, 10, { checks: checks as Check[] | undefined, committedAt: minutesAgo(2) }),
			]);
			expect(advanceQueue(queue, NOW)).toEqual(step);
			expect(queue.did).toEqual([]);
		}
	});

	it("runs the jobs again that no runner took, once per run", () => {
		const queue = github(
			[
				pull(5, 10, { checks: [check("cancel", 5, "7"), check("cancel", 5, "7"), check("pass", 5, "8")] }),
				pull(1, 60, { behind: true }),
			],
			{
				jobs: {
					"7": [runnerless("end-to-end", 2), runnerless("check (macos-15)", 2), job("check (intel)", "success")],
				},
			},
		);
		expect(advanceQueue(queue, NOW).said).toBe(
			"Ran #5's jobs again that no runner took: end-to-end, check (macos-15).",
		);
		expect(queue.did).toEqual(["rerun 7"]);
	});

	it("waits for a run whose jobs no runner took while others in it still run", () => {
		const queue = github([pull(5, 10, { checks: [check("cancel", 5, "7")] }), pull(1, 60, { behind: true })], {
			jobs: { "7": [runnerless("end-to-end"), job("lint", null)] },
		});
		expect(advanceQueue(queue, NOW).said).toBe("#5 is being tested; the queue waits.");
		expect(queue.did).toEqual([]);
	});

	it("takes a job cancelled otherwise for a failure, running nothing again", () => {
		for (const jobs of [
			// Cancelled by someone, or timed out, on a runner that took it.
			[job("end-to-end", "cancelled")],
			// Cancelled by someone while it waited for a runner.
			[job("end-to-end", "cancelled", { runnerName: "", steps: 0, annotations: ["The operation was canceled."] })],
			// No runner took one, but another failed.
			[runnerless("end-to-end"), job("check (macos-15)", "failure")],
			// No runner took it in any of its attempts.
			[runnerless("end-to-end", MAX_ATTEMPTS)],
		]) {
			const queue = github([pull(5, 10, { checks: [check("cancel", 5, "7")] }), pull(1, 60, { behind: true })], {
				jobs: { "7": jobs },
			});
			expect(advanceQueue(queue, NOW).said).toBe("Brought #1 up to date with main; CI runs on it now.");
			expect(queue.did).toEqual(["update #1"]);
		}
	});

	it("runs main's last CI run's and the last release's jobs again that no runner took", () => {
		const queue = github([], {
			watched: [
				{ id: "20", name: "CI on main", completed: true },
				{ id: "21", name: "the release of v0.4.0", completed: true },
			],
			jobs: {
				"20": [runnerless("end-to-end"), job("check (macos-15)", "success")],
				"21": [
					runnerless("check / end-to-end", 3),
					job("check / check (macos-15)", "success", { attempt: 3 }),
					job("write the release's files", "skipped", { attempt: 3 }),
					job("attest and publish", "skipped", { attempt: 3 }),
				],
			},
		});
		expect(rerunWatchedRuns(queue)).toEqual([
			"Ran CI on main's jobs again that no runner took: end-to-end.",
			"Ran the release of v0.4.0's jobs again that no runner took: check / end-to-end.",
		]);
		expect(queue.did).toEqual(["rerun 20", "rerun 21"]);
	});

	it("leaves main's and the release's runs that run, passed, failed or found no runner in every attempt", () => {
		const queue = github([], {
			watched: [
				{ id: "20", name: "CI on main", completed: false },
				{ id: "21", name: "the release of v0.4.0", completed: true },
				{ id: "22", name: "the release of v0.4.1", completed: true },
				{ id: "23", name: "the release of v0.4.2", completed: true },
			],
			jobs: {
				"20": [runnerless("end-to-end"), job("check (macos-15)", null)],
				"21": [job("check", "success"), job("attest and publish", "success")],
				"22": [runnerless("end-to-end"), job("check", "failure"), job("attest and publish", "skipped")],
				"23": [runnerless("end-to-end", MAX_ATTEMPTS), job("check", "success", { attempt: MAX_ATTEMPTS })],
			},
		});
		expect(rerunWatchedRuns(queue)).toEqual([
			`No runner took the release of v0.4.2's jobs in ${MAX_ATTEMPTS} attempts; running them again is yours.`,
		]);
		expect(queue.did).toEqual([]);
	});

	it("runs main's and the release's jobs again before it moves the queue, which goes on if GitHub refuses one", async () => {
		const queue = github([pull(1, 60, { behind: true })], {
			watched: [
				{ id: "20", name: "CI on main", completed: true },
				{ id: "21", name: "the release of v0.4.0", completed: true },
			],
			jobs: { "20": [runnerless("end-to-end")], "21": [runnerless("check / end-to-end")] },
			refusesRerun: { "20": "run 20 cannot be rerun; its workflow file may be broken" },
		});
		const said: string[] = [];
		await advanceQueueThroughMerges(
			queue,
			(line) => said.push(line),
			async () => {},
			() => NOW,
		);
		expect(said).toEqual([
			"Ran the release of v0.4.0's jobs again that no runner took: check / end-to-end.",
			"Brought #1 up to date with main; CI runs on it now.",
		]);
		expect(queue.did).toEqual(["rerun 21", "update #1"]);
	});

	it("passes over one that failed, one CI never came to and one that passed long ago without merging", () => {
		const queue = github([
			pull(5, 10, { checks: [check("fail")] }),
			pull(6, 10, { committedAt: minutesAgo(180) }),
			// Its auto-merge renewed after the pass, which did not merge it either.
			pull(7, 10, { checks: [check("pass", 120)], autoMergeEnabledAt: minutesAgo(100) }),
			pull(1, 60, { behind: true }),
		]);
		expect(advanceQueue(queue, NOW).said).toBe("Brought #1 up to date with main; CI runs on it now.");
	});

	it("turns auto-merge off and on again on one that passed minutes ago without merging, once a pass", () => {
		const renewed = {
			said: "#5 passed 5 minutes ago, but auto-merge did not merge it; turned auto-merge off and on again, which merges it.",
			merging: 5,
		};
		const cases: [Partial<Pull>, QueueStep, string[]][] = [
			[{ checks: [check("pass")], autoMergeEnabledAt: minutesAgo(30) }, renewed, ["renew #5"]],
			// Within the hour a pass holds the queue for, or past it.
			[
				{ checks: [check("pass", 120)], autoMergeEnabledAt: minutesAgo(200) },
				{ ...renewed, said: renewed.said.replace("5 minutes", "120 minutes") },
				["renew #5"],
			],
			// Auto-merge has had too little time to act yet.
			[
				{ checks: [check("pass", 1)], autoMergeEnabledAt: minutesAgo(30) },
				{ said: "#5 passed and merges itself.", merging: 5 },
				[],
			],
			// Renewed already since the pass.
			[
				{ checks: [check("pass")], autoMergeEnabledAt: minutesAgo(3) },
				{ said: "#5 passed and merges itself.", merging: 5 },
				[],
			],
		];
		for (const [rest, step, did] of cases) {
			const queue = github([pull(5, 10, rest), pull(1, 60, { behind: true })]);
			expect(advanceQueue(queue, NOW)).toEqual(step);
			expect(queue.did).toEqual(did);
		}
	});

	it("holds the queue as any pass does when turning auto-merge off and on fails", () => {
		const refusesRenewal = "it changes a workflow, which the App may not merge; turning it off and on is yours";
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const queue = github([
				pull(5, 10, { checks: [check("pass")], autoMergeEnabledAt: minutesAgo(30), refusesRenewal }),
				pull(1, 60, { behind: true }),
			]);
			expect(advanceQueue(queue, NOW)).toEqual({ said: "#5 passed and merges itself.", merging: 5 });
			expect(queue.did).toEqual([]);
			expect(errors).toHaveBeenCalledWith(expect.stringContaining(refusesRenewal));
			// For an hour at most.
			const stale = github([
				pull(5, 10, { checks: [check("pass", 120)], autoMergeEnabledAt: minutesAgo(200), refusesRenewal }),
				pull(1, 60, { behind: true }),
			]);
			expect(advanceQueue(stale, NOW).said).toBe("Brought #1 up to date with main; CI runs on it now.");
		} finally {
			errors.mockRestore();
		}
	});

	it("goes on with the next when GitHub refuses to update one", () => {
		const queue = github([
			pull(1, 60, { behind: true, refuses: "refusing to allow a GitHub App to create or update workflow" }),
			pull(2, 30, { behind: true }),
		]);
		expect(advanceQueue(queue, NOW).said).toBe("Brought #2 up to date with main; CI runs on it now.");
		expect(advanceQueue(github([]), NOW).said).toBe("No pull request waits to be brought up to date with main.");
	});

	it("waits for one that passed to merge itself, then moves on", async () => {
		const pulls = [pull(5, 10, { checks: [check("pass")] }), pull(1, 60, { behind: true })];
		const queue = github(pulls);
		const said: string[] = [];
		const slept: number[] = [];
		const sleep = async (ms: number) => {
			slept.push(ms);
			if (slept.length === 2) pulls.shift();
		};
		await advanceQueueThroughMerges(
			queue,
			(line) => said.push(line),
			sleep,
			() => NOW,
		);
		expect(said).toEqual(["#5 passed and merges itself.", "Brought #1 up to date with main; CI runs on it now."]);
		expect(slept).toEqual([MERGE_POLL_MS, MERGE_POLL_MS]);
		expect(queue.did).toEqual(["update #1"]);
	});

	it("stops waiting for one that does not merge within a few minutes", async () => {
		const queue = github([pull(5, 10, { checks: [check("pass")] }), pull(1, 60, { behind: true })]);
		const said: string[] = [];
		let slept = 0;
		const sleep = async (ms: number) => {
			slept += ms;
		};
		await advanceQueueThroughMerges(
			queue,
			(line) => said.push(line),
			sleep,
			() => NOW,
		);
		expect(said).toEqual(["#5 passed and merges itself."]);
		expect(slept).toBe(MERGE_WAIT_MS);
		expect(queue.did).toEqual([]);
	});
});

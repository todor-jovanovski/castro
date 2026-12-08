import { describe, expect, it } from "vitest";
import {
	advanceQueue,
	advanceQueueThroughMerges,
	type Check,
	MERGE_POLL_MS,
	MERGE_WAIT_MS,
	type QueuedPullRequest,
	type QueueGithub,
} from "./merge-queue.ts";

const NOW = new Date("2026-12-03T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

interface Pull extends QueuedPullRequest {
	behind?: boolean;
	checks?: Check[];
	committedAt?: string;
	/** Why GitHub refuses to update its branch, if it does. */
	refuses?: string;
}

const check = (bucket: string, completedMinutesAgo = 5, run = "100"): Check => ({
	name: `check (${bucket})`,
	bucket,
	link: `https://github.com/todor-jovanovski/castro/actions/runs/${run}/job/1`,
	completedAt: bucket === "pending" ? "0001-01-01T00:00:00Z" : minutesAgo(completedMinutesAgo),
});

/** GitHub with these pull requests in the queue, recording what the queue does. */
function github(pulls: Pull[]): QueueGithub & { did: string[] } {
	const did: string[] = [];
	const find = (pull: QueuedPullRequest) => pulls.find((candidate) => candidate.number === pull.number) as Pull;
	return {
		did,
		queued: () => pulls.map(({ number, createdAt, headRefOid }) => ({ number, createdAt, headRefOid })),
		behind: (pull) => find(pull).behind ?? false,
		requiredChecks: (pull) => find(pull).checks,
		committedAt: (commit) => new Date(pulls.find((pull) => pull.headRefOid === commit)?.committedAt ?? minutesAgo(600)),
		rerunFailedJobs: (run) => {
			did.push(`rerun ${run}`);
		},
		updateBranch: (pull) => {
			const refusal = find(pull).refuses;
			if (refusal) throw new Error(refusal);
			did.push(`update #${pull.number}`);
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

	it("runs the jobs GitHub cancelled again, once per run", () => {
		const queue = github([
			pull(5, 10, { checks: [check("cancel", 5, "7"), check("cancel", 5, "7"), check("pass", 5, "8")] }),
			pull(1, 60, { behind: true }),
		]);
		expect(advanceQueue(queue, NOW).said).toBe("Ran #5's cancelled jobs again: check (cancel), check (cancel).");
		expect(queue.did).toEqual(["rerun 7"]);
	});

	it("passes over one that failed, one CI never came to and one that passed long ago without merging", () => {
		const queue = github([
			pull(5, 10, { checks: [check("fail")] }),
			pull(6, 10, { committedAt: minutesAgo(180) }),
			pull(7, 10, { checks: [check("pass", 120)] }),
			pull(1, 60, { behind: true }),
		]);
		expect(advanceQueue(queue, NOW).said).toBe("Brought #1 up to date with main; CI runs on it now.");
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

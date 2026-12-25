import { describe, expect, it } from "vitest";
import { type CiRun, type CiSource, ciVerdict } from "./release-ci.ts";

const passed: CiRun = { status: "completed", conclusion: "success", url: "https://ci/passed" };
const failed: CiRun = { status: "completed", conclusion: "failure", url: "https://ci/failed" };
const running: CiRun = { status: "in_progress", conclusion: "", url: "https://ci/running" };

/** GitHub as a table: each commit's runs, merged heads and tree. */
function source(commits: Record<string, { runs?: CiRun[]; heads?: string[]; tree: string }>): CiSource {
	const commit = (sha: string) => commits[sha] ?? { tree: `tree of ${sha}` };
	return {
		runs: (sha) => commit(sha).runs ?? [],
		mergedHeads: (sha) => commit(sha).heads ?? [],
		tree: (sha) => commit(sha).tree,
	};
}

describe("whether CI passed on a commit to release", () => {
	it("passes a commit CI passed on", () => {
		expect(ciVerdict("aaaaaaa1", source({ aaaaaaa1: { runs: [failed, passed], tree: "t1" } }))).toEqual({
			passed: true,
		});
	});

	it("passes a merge no CI ran on when CI passed on the head it merged with the same files", () => {
		const github = source({
			merge000: { heads: ["head000"], tree: "t1" },
			head000: { runs: [passed], tree: "t1" },
		});
		expect(ciVerdict("merge000", github)).toEqual({
			passed: true,
			message: "CI passed on head000, the head of the pull request merge00 merged, with the same files.",
		});
	});

	it("fails a merge whose files differ from the head CI passed on", () => {
		const github = source({
			merge000: { heads: ["head000"], tree: "t1" },
			head000: { runs: [passed], tree: "t0" },
		});
		expect(ciVerdict("merge000", github)).toEqual({
			passed: false,
			message: "CI has not passed on merge00, and has no run on it; gh workflow run ci.yml --ref main starts one.",
		});
	});

	it("says CI is still running, or where it failed", () => {
		expect(ciVerdict("bbbbbbb1", source({ bbbbbbb1: { runs: [running], tree: "t1" } }))).toEqual({
			passed: false,
			message: "CI is still running on bbbbbbb: https://ci/running",
		});
		expect(ciVerdict("bbbbbbb1", source({ bbbbbbb1: { runs: [failed], tree: "t1" } }))).toEqual({
			passed: false,
			message: "CI has not passed on bbbbbbb: https://ci/failed",
		});
	});
});

// Whether CI passed on the commit a release is cut from (ADR-0021). It passed when a run of CI on that commit did, or
// when the commit is a pull request's merge with the very files a passing run tested: a merge that auto-merge makes
// with a workflow's token starts no CI on main, but the rule on main had CI pass on the pull request's head, up to date
// with main, so the merge commit holds the very files of the head it merged.

export interface CiRun {
	status: string;
	conclusion: string;
	url: string;
}

/** What GitHub knows of a commit, as gh reads it. */
export interface CiSource {
	/** CI's runs on a commit. */
	runs(commit: string): CiRun[];
	/** The heads of the pull requests a commit merged. */
	mergedHeads(commit: string): string[];
	/** A commit's tree. */
	tree(commit: string): string;
}

export type CiVerdict = { passed: true; message?: string } | { passed: false; message: string };

export function ciVerdict(commit: string, source: CiSource): CiVerdict {
	const short = commit.slice(0, 7);
	const runs = source.runs(commit);
	if (runs.some(succeeded)) return { passed: true };
	const tree = source.tree(commit);
	for (const head of source.mergedHeads(commit)) {
		if (source.tree(head) === tree && source.runs(head).some(succeeded)) {
			return {
				passed: true,
				message: `CI passed on ${head.slice(0, 7)}, the head of the pull request ${short} merged, with the same files.`,
			};
		}
	}
	const pending = runs.find((run) => run.status !== "completed");
	if (pending) return { passed: false, message: `CI is still running on ${short}: ${pending.url}` };
	return { passed: false, message: `CI has not passed on ${short}${runs[0] ? `: ${runs[0].url}` : "."}` };
}

function succeeded(run: CiRun): boolean {
	return run.status === "completed" && run.conclusion === "success";
}

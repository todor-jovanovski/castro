// What tells one build of Castro from another among installed versions: Castro's version and the commit it was built
// from, plus the time for a build of uncommitted changes, so every such build installs beside the others.
import { spawnSync } from "node:child_process";
import { repoDir } from "./paths.ts";

export function buildId(version: string, now = new Date()): string {
	const head = git("rev-parse", "--short=7", "HEAD");
	if (head === undefined) return `${version}+local.${timestamp(now)}`;
	const dirty = (git("status", "--porcelain") ?? "x") !== "";
	return dirty ? `${version}+${head}.dirty.${timestamp(now)}` : `${version}+${head}`;
}

/** UTC, to the second, as in 20261127T104512. */
function timestamp(date: Date): string {
	return date
		.toISOString()
		.replace(/\.\d+Z$/, "")
		.replaceAll(/[-:]/g, "");
}

function git(...args: string[]): string | undefined {
	const result = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
	return result.status === 0 ? result.stdout.trim() : undefined;
}

// What tells one build of Castro from another among installed versions: a release is its version alone, built only from
// a clean checkout of its tag, and any other build is the version and the commit it was built from, plus the time for a
// build of uncommitted changes, so every such build installs beside the others and none passes for a release.
import { spawnSync } from "node:child_process";
import { repoDir } from "./paths.ts";

/** CI names the tag it builds a release from in CASTRO_RELEASE_TAG, such as v0.2.0. */
export function buildId(version: string, now = new Date(), releaseTag = process.env.CASTRO_RELEASE_TAG): string {
	if (releaseTag) return releaseBuildId(version, releaseTag);
	const head = git("rev-parse", "--short=7", "HEAD");
	if (head === undefined) return `${version}+local.${timestamp(now)}`;
	const dirty = (git("status", "--porcelain") ?? "x") !== "";
	return dirty ? `${version}+${head}.dirty.${timestamp(now)}` : `${version}+${head}`;
}

function releaseBuildId(version: string, tag: string): string {
	if (tag !== `v${version}`) throw new Error(`The release tag ${tag} does not name package.json's version, ${version}`);
	const tagged = git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`);
	if (tagged === undefined || tagged !== git("rev-parse", "HEAD")) {
		throw new Error(`The checkout is not the commit ${tag} tags, so it cannot build that release`);
	}
	if ((git("status", "--porcelain") ?? "x") !== "") {
		throw new Error(`The checkout of ${tag} has uncommitted changes, so it cannot build that release`);
	}
	return version;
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

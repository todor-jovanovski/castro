// npm run release -- <patch|minor|major|version>: cuts a release of Castro (ADR-0021). It checks that main is clean,
// current with GitHub and passed CI there, sets the version in package.json, commits it, which runs the full suite
// again through the pre-commit hook, and tags the commit v<version>. Pushing the commit and the tag is yours; the tag
// runs .github/workflows/release.yml, which tests it on clean Macs and publishes the package it tested.
// The first release, of the version package.json already has, takes that version and tags HEAD without a commit.
// Needs gh, signed in, to see CI's runs.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bumpVersion, compareVersions, parseVersion } from "../src/setup/versions.ts";
import { repoDir } from "./paths.ts";

const USAGE = "Usage: npm run release -- <patch|minor|major|version>, such as npm run release -- minor";

const requested = process.argv[2];
if (!requested || process.argv.length > 3) fail(USAGE);

const current = (JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8")) as { version: string }).version;
const next =
	requested === "patch" || requested === "minor" || requested === "major"
		? bumpVersion(current, requested)
		: requested.replace(/^v/, "");
if (!parseVersion(next) || next.includes("+"))
	fail(`${requested} is neither patch, minor, major nor a version. ${USAGE}`);
const tag = `v${next}`;

if (git("symbolic-ref", "--quiet", "--short", "HEAD") !== "main")
	fail("Releases are cut from main; switch to it first.");
if (git("status", "--porcelain") !== "") fail("The checkout has uncommitted changes; commit or stash them first.");
run("git", ["fetch", "--quiet", "--tags", "origin", "main"]);
const head = git("rev-parse", "HEAD");
if (head !== git("rev-parse", "origin/main")) fail("main differs from GitHub's; push or pull until they are the same.");
if (git("tag", "--list", tag) !== "" || git("ls-remote", "--tags", "origin", `refs/tags/${tag}`) !== "") {
	fail(`${tag} exists already.`);
}
if (next === current) {
	if (git("tag", "--list", "v*") !== "") fail(`${current} is package.json's version already; release a newer one.`);
} else if (compareVersions(next, current) <= 0) {
	fail(`${next} is not newer than package.json's version, ${current}.`);
}
requireCiPassed(head);

if (next !== current) {
	run("npm", ["version", next, "--no-git-tag-version"]);
	console.log(`Committing the version ${next}; the pre-commit hook runs the full suite, which takes a few minutes.`);
	run("git", ["commit", "--quiet", "--message", `Release ${next}`, "--", "package.json", "package-lock.json"]);
}
run("git", ["tag", "--annotate", tag, "--message", `Castro ${next}`]);
console.log(`Tagged ${tag}. Pushing it publishes the release once CI passes on it:`);
console.log(`  git push --atomic origin main ${tag}`);

/** CI must have passed on the commit on GitHub, since the release workflow runs the same suite on it again. */
function requireCiPassed(commit: string): void {
	const listed = spawnSync(
		"gh",
		["run", "list", "--workflow", "ci.yml", "--commit", commit, "--json", "status,conclusion,url"],
		{ cwd: repoDir, encoding: "utf8" },
	);
	if (listed.error) fail(`Checking CI needs gh: ${listed.error.message}`);
	if (listed.status !== 0) fail(`gh could not list CI's runs: ${listed.stderr.trim()}`);
	const runs = JSON.parse(listed.stdout) as { status: string; conclusion: string; url: string }[];
	if (runs.some((ciRun) => ciRun.status === "completed" && ciRun.conclusion === "success")) return;
	const pending = runs.find((ciRun) => ciRun.status !== "completed");
	if (pending) fail(`CI is still running on ${commit.slice(0, 7)}: ${pending.url}`);
	fail(`CI has not passed on ${commit.slice(0, 7)}${runs[0] ? `: ${runs[0].url}` : ""}.`);
}

function git(...args: string[]): string {
	const result = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
	if (result.status !== 0 && args[0] !== "symbolic-ref") {
		fail(`git ${args.join(" ")} failed: ${result.stderr.trim() || result.error?.message}`);
	}
	return result.stdout?.trim() ?? "";
}

function run(command: string, args: string[]): void {
	const result = spawnSync(command, args, { cwd: repoDir, stdio: "inherit" });
	if (result.status !== 0) fail(`${command} ${args.join(" ")} failed.`);
}

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

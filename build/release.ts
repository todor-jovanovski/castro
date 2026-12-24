// npm run release -- <patch|minor|major|version>: cuts a release of Castro (ADR-0021). It checks that main is clean,
// current with GitHub and passed CI there, as build/release-ci.ts decides, and that the package installs from scratch
// and starts on this Mac, since CI's Macs are Intel ones (ADR-0029), sets the version in package.json, commits it and
// tags the commit v<version>. Pushing the commit and the tag is yours; the tag runs .github/workflows/release.yml,
// which builds the package on a clean Mac, tests that it installs, updates and starts, and publishes it.
// The first release, of the version package.json already has, takes that version and tags HEAD without a commit.
// Needs gh, signed in, to see CI's runs.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bumpVersion, compareVersions, parseVersion } from "../src/setup/versions.ts";
import { repoDir } from "./paths.ts";
import { type CiRun, ciVerdict } from "./release-ci.ts";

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
console.log("Testing that the package installs from scratch and starts on this Mac.");
run("npm", ["run", "build"]);
run("npx", ["vitest", "run", "--project", "package", "test/package/install-script", "test/package/smoke"]);

if (next !== current) {
	run("npm", ["version", next, "--no-git-tag-version"]);
	console.log(`Committing the version ${next}.`);
	run("git", ["commit", "--quiet", "--message", `Release ${next}`, "--", "package.json", "package-lock.json"]);
}
run("git", ["tag", "--annotate", tag, "--message", `Castro ${next}`]);
console.log(`Tagged ${tag}. Pushing it publishes the release once CI passes on it:`);
console.log(`  git push --atomic origin main ${tag}`);

/** CI must have passed on the commit on GitHub, since the release workflow tests only what a release adds to it. */
function requireCiPassed(commit: string): void {
	const verdict = ciVerdict(commit, {
		runs: (sha) =>
			gh<CiRun[]>("run", "list", "--workflow", "ci.yml", "--commit", sha, "--json", "status,conclusion,url"),
		mergedHeads: (sha) =>
			gh<{ head: { sha: string } }[]>("api", `repos/{owner}/{repo}/commits/${sha}/pulls`).map((pull) => pull.head.sha),
		tree: (sha) => gh<{ tree: { sha: string } }>("api", `repos/{owner}/{repo}/git/commits/${sha}`).tree.sha,
	});
	if (!verdict.passed) fail(verdict.message);
	if (verdict.message) console.log(verdict.message);
}

/** gh's JSON answer. */
function gh<T>(...args: string[]): T {
	const result = spawnSync("gh", args, { cwd: repoDir, encoding: "utf8" });
	if (result.error) fail(`Checking CI needs gh: ${result.error.message}`);
	if (result.status !== 0) fail(`gh ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim()}`);
	return JSON.parse(result.stdout) as T;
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

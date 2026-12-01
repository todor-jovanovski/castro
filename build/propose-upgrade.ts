// node build/propose-upgrade.ts <folder>: proposes each upgrade the upgrade workflow prepared (ADR-0021), from a folder
// holding one folder per upgrade with its change.patch and summary.json, as build/upgrade.ts writes them. Each goes on
// the branch upgrade/<component>, rebuilt on main, with a pull request that merges itself once CI passes, but for
// those that wait for you; CI is started on the branch, since a push with a workflow's token starts no workflow.
// A branch with commits of anyone else's is left alone, and one already holding the upgrade on main is not pushed again;
// a component found at its newest version has its pull request closed, as when it was moved by hand.
// Preparing an upgrade runs code it brings, such as plugins' updates, which could change any file of the checkout, so
// a change outside the files its component moves, such as a workflow, is refused rather than proposed.
// It uses node's built-ins alone, so the job that can write the repository installs no packages and runs no others.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What build/upgrade.ts found: an upgrade to propose, or that the component is at its newest version. */
type Summary = { component: string } & ({ upToDate: true } | { title: string; body: string; waits: boolean });

/** The files each component's upgrade may change. */
const ALLOWED: Record<string, RegExp[]> = {
	pi: [
		/^package\.json$/,
		/^package-lock\.json$/,
		/^build\/pi\/\d+\.\d+\.\d+\/[^/]+$/,
		/^build\/pi\/\d+\.\d+\.\d+\/install-lock\/package(-lock)?\.json$/,
	],
	node: [/^\.node-version$/, /^package\.json$/, /^build\/node\/\d+\.\d+\.\d+\.json$/],
	"node-major": [/^\.node-version$/, /^package\.json$/, /^build\/node\/\d+\.\d+\.\d+\.json$/],
	neovim: [/^build\/neovim\/\d+\.\d+\.\d+\.json$/],
	"neovim-minor": [/^build\/neovim\/\d+\.\d+\.\d+\.json$/],
	plugins: [/^nvim\/nvim-pack-lock\.json$/, /^nvim\/castro-tools-lock\.json$/],
	tools: [/^nvim\/castro-tools-lock\.json$/],
	herdr: [/^build\/ci-tools\.json$/],
	dotnet: [/^build\/ci-tools\.json$/],
	"dotnet-major": [/^build\/ci-tools\.json$/, /^test\/fixtures\/csharp\/global\.json$/],
};

const BOT = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };

const folder = process.argv[2];
if (!folder) throw new Error("Usage: node build/propose-upgrade.ts <folder of prepared upgrades>");
// The commit every upgrade was prepared on, which main may have moved past since.
const base = git("rev-parse", "HEAD");
let failed = false;
for (const name of readdirSync(folder).sort()) {
	const dir = join(folder, name);
	try {
		const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")) as Summary;
		if (summary.component !== name || !(name in ALLOWED)) throw new Error(`${name} is no component's upgrade`);
		if ("upToDate" in summary) closeStale(name);
		else await propose(summary, join(dir, "change.patch"));
	} catch (error) {
		console.error(`Proposing ${name} failed: ${(error as Error).message}`);
		failed = true;
	} finally {
		// Whatever an upgrade left, refused or proposed, never reaches the next one.
		resetToBase();
	}
}
if (failed) process.exitCode = 1;

/** Whether the branch exists and holds only the upgrade workflow's commits, which it may replace or close. */
function ownBranch(branch: string): { exists: boolean; own: boolean } {
	const remote = `refs/remotes/origin/${branch}`;
	const exists = spawnSync("git", ["fetch", "--quiet", "origin", `+refs/heads/${branch}:${remote}`]).status === 0;
	if (!exists) return { exists, own: true };
	const authors = git("log", "--format=%ae", `${base}..${remote}`).split("\n").filter(Boolean);
	return { exists, own: authors.every((author) => author === BOT.email) };
}

async function propose(summary: Extract<Summary, { title: string }>, patch: string): Promise<void> {
	const { component, title, body, waits } = summary;
	const branch = `upgrade/${component}`;
	const remote = `refs/remotes/origin/${branch}`;
	const { exists, own } = ownBranch(branch);
	if (!own) {
		console.log(`${branch} has commits from someone else, so it is left as it is.`);
		return;
	}
	const changed = git("apply", "--numstat", "-z", patch)
		.split("\0")
		.filter(Boolean)
		.map((line) => line.split("\t")[2] ?? "");
	const outside = changed.filter((path) => !ALLOWED[component]?.some((allowed) => allowed.test(path)));
	if (changed.length === 0 || outside.length > 0) {
		throw new Error(`the upgrade changes files it may not: ${outside.join(", ") || "none at all"}`);
	}
	resetToBase();
	git("apply", "--index", patch);
	await checkContent(component);
	// The workflow's own name, whatever the environment says, since it tells the branch is the workflow's alone.
	const identity = {
		GIT_AUTHOR_NAME: BOT.name,
		GIT_AUTHOR_EMAIL: BOT.email,
		GIT_COMMITTER_NAME: BOT.name,
		GIT_COMMITTER_EMAIL: BOT.email,
	};
	run("git", ["commit", "--quiet", "--no-verify", "--message", title], identity);
	if (
		exists &&
		spawnSync("git", ["diff", "--quiet", remote, "HEAD"]).status === 0 &&
		spawnSync("git", ["merge-base", "--is-ancestor", base, remote]).status === 0
	) {
		console.log(`${branch} already holds "${title}" on top of main.`);
		return;
	}
	git("push", "--force", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
	const description = `${body}\n\n---\nPrepared by the upgrade workflow with \`npm run upgrade -- ${component}\`.\n`;
	const open = JSON.parse(gh("pr", "list", "--head", branch, "--state", "open", "--json", "number")) as {
		number: number;
	}[];
	const number = open[0]?.number;
	if (number === undefined)
		gh("pr", "create", "--head", branch, "--base", "main", "--title", title, "--body", description);
	else gh("pr", "edit", String(number), "--title", title, "--body", description);
	if (!waits) gh("pr", "merge", branch, "--auto", "--squash");
	gh("workflow", "run", "ci.yml", "--ref", branch);
	console.log(`Proposed "${title}" on ${branch}${waits ? ", where it waits for you" : ""}.`);
}

/**
 * Refuses what an allowed file may still carry beyond its upgrade: package.json changes but for the versions the
 * component moves, the tool lockfile's other part, and pi's files other than those at its tag. pi's package-lock.json
 * is written here again by npm from package.json, running no package, rather than taken from the prepared change.
 */
async function checkContent(component: string): Promise<void> {
	const before = (path: string) => {
		const shown = spawnSync("git", ["show", `${base}:${path}`], { encoding: "utf8" });
		if (shown.status !== 0) throw new Error(`git show ${path} failed: ${shown.stderr.trim()}`);
		return shown.stdout;
	};
	const after = (path: string) => readFileSync(path, "utf8");
	const changed = git("diff", "--cached", "--name-only", base).split("\n").filter(Boolean);
	if (changed.includes("package.json")) {
		const old = JSON.parse(before("package.json")) as Record<string, unknown>;
		const now = JSON.parse(after("package.json")) as Record<string, unknown>;
		const moves = component === "pi" ? "dependencies" : "engines";
		const { [moves]: oldMoved, ...oldRest } = old;
		const { [moves]: newMoved, ...newRest } = now;
		const sameKeys = JSON.stringify(Object.keys(oldMoved ?? {})) === JSON.stringify(Object.keys(newMoved ?? {}));
		if (JSON.stringify(oldRest) !== JSON.stringify(newRest) || !sameKeys) {
			throw new Error(`the upgrade changes package.json beyond the versions in its ${moves}`);
		}
	}
	if (changed.includes("nvim/castro-tools-lock.json")) {
		const kept = component === "plugins" ? ["registry", "tools"] : ["parsers", "pluginFiles"];
		const old = JSON.parse(before("nvim/castro-tools-lock.json")) as Record<string, unknown>;
		const now = JSON.parse(after("nvim/castro-tools-lock.json")) as Record<string, unknown>;
		for (const part of kept) {
			if (JSON.stringify(old[part]) !== JSON.stringify(now[part])) {
				throw new Error(`the ${component} upgrade changes the tool lockfile's ${part}`);
			}
		}
	}
	if (component === "pi") {
		const version = (JSON.parse(after("package.json")) as { dependencies: Record<string, string> }).dependencies[
			"@earendil-works/pi-coding-agent"
		];
		const raw = `https://raw.githubusercontent.com/earendil-works/pi/v${version}`;
		const piFiles: [string, string][] = [
			["scripts/build-coding-agent-bundle.mjs", "build-coding-agent-bundle.mjs"],
			["packages/coding-agent/install-lock/package.json", "install-lock/package.json"],
			["packages/coding-agent/install-lock/package-lock.json", "install-lock/package-lock.json"],
			["LICENSE", "LICENSE"],
		];
		for (const [source, target] of piFiles) {
			const response = await fetch(`${raw}/${source}`, { signal: AbortSignal.timeout(60_000) });
			if (!response.ok) throw new Error(`could not read pi's ${source} at v${version}: HTTP ${response.status}`);
			if ((await response.text()) !== after(`build/pi/${version}/${target}`)) {
				throw new Error(`build/pi/${version}/${target} is not pi's ${source} at v${version}`);
			}
		}
		const patches = changed.filter((path) => path.endsWith("/castro.patch"));
		const oldPatch = git("ls-tree", "-r", "--name-only", base, "build/pi")
			.split("\n")
			.find((path) => path.endsWith("/castro.patch"));
		if (!oldPatch || patches.some((path) => after(path) !== before(oldPatch))) {
			throw new Error("the upgrade changes Castro's patch to pi's build script");
		}
		run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"]);
		git("add", "package-lock.json");
	}
}

/** Closes the open pull request of a component found at its newest version, and deletes its branch. */
function closeStale(component: string): void {
	const branch = `upgrade/${component}`;
	const { exists, own } = ownBranch(branch);
	if (!exists || !own) return;
	const open = JSON.parse(gh("pr", "list", "--head", branch, "--state", "open", "--json", "number")) as {
		number: number;
	}[];
	const number = open[0]?.number;
	if (number !== undefined) {
		gh("pr", "close", String(number), "--delete-branch", "--comment", `${component} is at its newest version on main.`);
		console.log(`Closed ${branch}, since ${component} is at its newest version on main.`);
	}
}

function resetToBase(): void {
	git("checkout", "--quiet", "--force", "--detach", base);
	git("clean", "--quiet", "--force", "-d");
}

function git(...args: string[]): string {
	return run("git", args);
}

function gh(...args: string[]): string {
	return run("gh", args);
}

function run(command: string, args: string[], env: Record<string, string> = {}): string {
	const result = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, ...env } });
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim() || result.error?.message}`,
		);
	}
	return result.stdout.trim();
}

// node build/propose-upgrade.ts <component> <folder>: proposes the upgrade of a component that the upgrade workflow
// prepared (ADR-0021), from a folder holding its change.patch and summary.json, as build/upgrade.ts writes them. It goes
// on the branch upgrade/<component>, rebuilt on main, with a pull request that merges itself once CI passes, but for
// the components that wait for you. It acts as Castro's GitHub App, whose token gh and git are given and whose slug is
// in APP_SLUG, since a pull request a workflow's own token opens runs no CI until you approve it, and CI a workflow
// starts on the branch never counts for the pull request.
// A branch with commits of anyone but the App's is left alone, and one already holding the upgrade on main is not
// pushed again; a component found at its newest version has its pull request closed, as when it was moved by hand.
// Preparing an upgrade runs code it brings, such as plugins' updates, which could change any file of the checkout, so
// a change outside the files its component moves, such as a workflow, is refused rather than proposed, as is one that
// moves more than its versions; the component comes from the workflow, and whether it waits for you is the
// component's to say, never what the job that prepared it wrote.
// It uses node's built-ins alone, so the job that can write the repository installs no packages and runs no others.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Component, isComponent, WAITING } from "./upgrade-components.ts";

/** What build/upgrade.ts found: an upgrade to propose, or that the component is at its newest version. */
type Summary = { component: string } & ({ upToDate: true } | { title: string; body: string });

/** The files each component's upgrade may change. */
const ALLOWED: Record<Component, RegExp[]> = {
	pi: [
		/^package\.json$/,
		/^package-lock\.json$/,
		/^build\/pi\/\d+\.\d+\.\d+\/(build-coding-agent-bundle\.mjs|castro\.patch|LICENSE)$/,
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

const [component, folder] = process.argv.slice(2);
if (!component || !isComponent(component) || !folder) {
	throw new Error("Usage: node build/propose-upgrade.ts <component> <folder of its prepared upgrade>");
}
const BOT = appIdentity(process.env.APP_SLUG);
// The commit the upgrade was prepared on, which main may have moved past since.
const base = git("rev-parse", "HEAD");
try {
	const summary = JSON.parse(readFileSync(join(folder, "summary.json"), "utf8")) as Summary;
	if (summary.component !== component) {
		throw new Error(`what was prepared is an upgrade of ${JSON.stringify(summary.component)}`);
	}
	if ("upToDate" in summary) closeStale(component);
	else await propose(component, summary, join(folder, "change.patch"));
} catch (error) {
	console.error(`Proposing ${component} failed: ${(error as Error).message}`);
	process.exitCode = 1;
} finally {
	// The checkout as it was, whatever the upgrade left in it.
	resetToBase();
}

/** The git identity of the App's bot account, as GitHub shows its commits. */
function appIdentity(slug: string | undefined): { name: string; email: string } {
	if (!slug) throw new Error("APP_SLUG names no GitHub App to propose upgrades as");
	const name = `${slug}[bot]`;
	return { name, email: `${gh("api", `users/${name}`, "--jq", ".id")}+${name}@users.noreply.github.com` };
}

/** Whether the branch exists and holds only the App's commits, which it may replace or close. */
function ownBranch(branch: string): { exists: boolean; own: boolean } {
	const remote = `refs/remotes/origin/${branch}`;
	const exists = spawnSync("git", ["fetch", "--quiet", "origin", `+refs/heads/${branch}:${remote}`]).status === 0;
	if (!exists) return { exists, own: true };
	const authors = git("log", "--format=%ae", `${base}..${remote}`).split("\n").filter(Boolean);
	return { exists, own: authors.every((author) => author === BOT.email) };
}

async function propose(component: Component, summary: Extract<Summary, { title: string }>, patch: string) {
	const { title, body } = summary;
	const waits = WAITING.has(component);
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
	const outside = changed.filter((path) => !ALLOWED[component].some((allowed) => allowed.test(path)));
	if (changed.length === 0 || outside.length > 0) {
		throw new Error(`the upgrade changes files it may not: ${outside.join(", ") || "none at all"}`);
	}
	resetToBase();
	git("apply", "--index", patch);
	checkModes();
	await checkContent(component);
	// The App's own name, whatever the environment says, since it tells the branch is the App's alone.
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
	console.log(`Proposed "${title}" on ${branch}${waits ? ", where it waits for you" : ""}.`);
}

/** Refuses a change that makes a file anything but a plain file, such as a symlink or a program. */
function checkModes(): void {
	for (const line of git("diff", "--cached", "--raw", "--no-renames", base).split("\n").filter(Boolean)) {
		const [, mode] = line.split(" ");
		const path = line.split("\t")[1];
		if (mode !== "100644" && mode !== "000000") throw new Error(`the upgrade makes ${path} a file of mode ${mode}`);
	}
}

/**
 * Refuses what an allowed file may still carry beyond its upgrade: package.json changes but for the versions the
 * component moves, the tool lockfile's other part, and pi's files other than those at its tag. pi's package-lock.json
 * is written here again by npm from package.json, running no package, rather than taken from the prepared change.
 */
async function checkContent(component: Component): Promise<void> {
	const before = (path: string) => {
		const shown = spawnSync("git", ["show", `${base}:${path}`], { encoding: "utf8" });
		if (shown.status !== 0) throw new Error(`git show ${path} failed: ${shown.stderr.trim()}`);
		return shown.stdout;
	};
	const after = (path: string) => readFileSync(path, "utf8");
	const changed = git("diff", "--cached", "--name-only", base).split("\n").filter(Boolean);
	const manifest = {
		old: JSON.parse(before("package.json")) as Manifest,
		now: JSON.parse(after("package.json")) as Manifest,
	};
	if (changed.includes("package.json")) {
		const moves = component === "pi" ? "dependencies" : "engines";
		const { [moves]: oldMoved, ...oldRest } = manifest.old;
		const { [moves]: newMoved, ...newRest } = manifest.now;
		const sameKeys = JSON.stringify(Object.keys(oldMoved ?? {})) === JSON.stringify(Object.keys(newMoved ?? {}));
		if (JSON.stringify(oldRest) !== JSON.stringify(newRest) || !sameKeys) {
			throw new Error(`the upgrade changes package.json beyond the versions in its ${moves}`);
		}
	}
	if (component === "node" || component === "node-major") {
		const version = after(".node-version").trim();
		if (!/^\d+\.\d+\.\d+$/.test(version) || manifest.now.engines?.node !== `>=${version}`) {
			throw new Error(`the upgrade asks for Node ${manifest.now.engines?.node}, not the ${version} it pins`);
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
		const version = manifest.now.dependencies?.["@earendil-works/pi-coding-agent"] ?? "";
		if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`the upgrade moves pi to ${version}, which is no version`);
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
		// Each package Castro shares with pi at the version pi's lockfile has, as build/upgrade.ts moves them, and the
		// rest as they were.
		const piLock = JSON.parse(after(`build/pi/${version}/install-lock/package-lock.json`)) as {
			packages: Record<string, { version?: string }>;
		};
		for (const [name, moved] of Object.entries(manifest.now.dependencies ?? {})) {
			const expected = piLock.packages[`node_modules/${name}`]?.version ?? manifest.old.dependencies?.[name];
			if (moved !== expected) throw new Error(`the upgrade moves ${name} to ${moved}, not pi's ${expected}`);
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

interface Manifest {
	dependencies?: Record<string, string>;
	engines?: Record<string, string>;
}

/** Closes the open pull request of a component found at its newest version, and deletes its branch. */
function closeStale(component: Component): void {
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

// node build/propose-upgrade.ts <folder>: proposes each upgrade the upgrade workflow prepared (ADR-0021), from a folder
// holding one folder per upgrade with its change.patch and summary.json, as build/upgrade.ts writes them. Each goes on
// the branch upgrade/<component>, rebuilt on main, with a pull request that merges itself once CI passes, but for
// those that wait for you; CI is started on the branch, since a push with a workflow's token starts no workflow.
// A branch with commits of anyone else's is left alone, and one already holding the upgrade on main is not pushed again.
// It uses node's built-ins alone, so the job that can write the repository installs no packages and runs no others.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Summary {
	component: string;
	title: string;
	body: string;
	waits: boolean;
}

const BOT = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };

const folder = process.argv[2];
if (!folder) throw new Error("Usage: node build/propose-upgrade.ts <folder of prepared upgrades>");
let failed = false;
for (const name of readdirSync(folder).sort()) {
	const dir = join(folder, name);
	try {
		propose(JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")) as Summary, join(dir, "change.patch"));
	} catch (error) {
		console.error(`Proposing ${name} failed: ${(error as Error).message}`);
		failed = true;
	}
}
if (failed) process.exitCode = 1;

function propose({ component, title, body, waits }: Summary, patch: string): void {
	if (!/^[a-z-]+$/.test(component)) throw new Error(`${component} names no component`);
	const branch = `upgrade/${component}`;
	const remote = `refs/remotes/origin/${branch}`;
	git("checkout", "--quiet", "--detach", "origin/main");
	const exists = spawnSync("git", ["fetch", "--quiet", "origin", `+refs/heads/${branch}:${remote}`]).status === 0;
	if (exists) {
		const authors = git("log", "--format=%ae", `origin/main..${remote}`).split("\n").filter(Boolean);
		if (authors.some((author) => author !== BOT.email)) {
			console.log(`${branch} has commits from someone else, so it is left as it is.`);
			return;
		}
	}
	git("apply", "--index", patch);
	git("-c", `user.name=${BOT.name}`, "-c", `user.email=${BOT.email}`, "commit", "--quiet", "--message", title);
	if (
		exists &&
		spawnSync("git", ["diff", "--quiet", remote, "HEAD"]).status === 0 &&
		spawnSync("git", ["merge-base", "--is-ancestor", "origin/main", remote]).status === 0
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

function git(...args: string[]): string {
	return run("git", args);
}

function gh(...args: string[]): string {
	return run("gh", args);
}

function run(command: string, args: string[]): string {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim() || result.error?.message}`,
		);
	}
	return result.stdout.trim();
}

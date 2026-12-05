import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withoutRepositoryVariables } from "../editor/workspace.ts";
import { applyFinishing, finishingPlan } from "./finishing.ts";
import { currentBranch } from "./git.ts";
import { emptyState } from "./task-state.ts";
import type { Task } from "./tasks.ts";

let root: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-finishing-")));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], {
		env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		encoding: "utf8",
	}).trim();
}

function commit(cwd: string, file: string): void {
	writeFileSync(join(cwd, file), `${file}\n`);
	git(cwd, "add", ".");
	git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", file);
}

function task(branches: string[], fresh: string[] = []): Task {
	return {
		name: "work",
		project: "/p",
		id: "t1",
		status: "finished",
		created: 0,
		worked: 0,
		branches,
		ideas: [],
		sessions: [],
		fresh,
		state: emptyState(),
	};
}

describe("finishing a task", () => {
	it("ticks only what would lose nothing, saying what the rest would lose", async () => {
		const main = join(root, "app");
		mkdirSync(main);
		git(main, "init", "-q", "-b", "main");
		commit(main, "a");
		git(main, "branch", "merged");
		git(main, "switch", "-q", "-c", "ahead");
		commit(main, "b");
		git(main, "switch", "-q", "main");
		const tree = join(root, "app-tree");
		git(main, "worktree", "add", "-q", "-b", "dirty", tree);
		writeFileSync(join(tree, "scratch"), "x");

		const plan = await finishingPlan(task(["merged", "ahead", "dirty", "gone"]), main, {
			here: main,
			sessions: [],
			pid: process.pid,
		});
		expect(plan.base).toBe("main");
		expect(plan.choices).toEqual([
			{ kind: "worktree", target: tree, ticked: false, loss: "1 untracked", note: undefined },
			{ kind: "branch", target: "merged", ticked: true, loss: undefined, note: undefined },
			{ kind: "branch", target: "ahead", ticked: false, loss: "1 commit not on main", note: undefined },
			{ kind: "branch", target: "dirty", ticked: true, loss: undefined, note: undefined },
		]);
	});

	it("moves a checkout on a branch to the default branch before deleting it, and leaves the worktree it runs in", async () => {
		const main = join(root, "app");
		mkdirSync(main);
		git(main, "init", "-q", "-b", "main");
		commit(main, "a");
		git(main, "switch", "-q", "-c", "done");
		const tree = join(root, "app-tree");
		git(main, "worktree", "add", "-q", "-b", "here", tree);

		const plan = await finishingPlan(task(["done", "here"], [tree]), main, { here: tree, sessions: [], pid: 1 });
		expect(plan.choices.find((choice) => choice.target === "done")?.note).toBe(`${main} moves to main first`);
		const outcome = await applyFinishing(plan, plan.choices, tree, undefined);
		expect(outcome.afterQuit).toEqual({ worktree: tree, branch: "here" });
		expect(outcome.said).toContain(`Moved ${main} to main`);
		expect(currentBranch(main)).toBe("main");
		expect(git(main, "branch", "--list", "done")).toBe("");
		expect(existsSync(tree)).toBe(true);
	});
});

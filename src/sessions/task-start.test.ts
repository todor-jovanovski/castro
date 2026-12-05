import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureProjectDir, withoutRepositoryVariables, workspaceOf } from "../editor/workspace.ts";
import { emptyState } from "../tasks/task-state.ts";
import { createTask, readTask } from "../tasks/tasks.ts";
import { planStart, startOnTask, typedPath } from "./task-start.ts";

let root: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-start-")));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
	execFileSync("git", ["-C", cwd, ...args], {
		env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

function repository(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "README.md"), "x\n");
	git(dir, "add", ".");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "x");
	return dir;
}

describe("starting an agent on a task", () => {
	it("starts in a checkout of the task's project, and refuses one of another project", async () => {
		const app = repository("app");
		const other = repository("other");
		const project = ensureProjectDir(workspaceOf(app));
		const task = await createTask(project, { name: "cart", state: emptyState(), branch: "feat/cart" });
		expect(planStart(app, { task, main: app })).toMatchObject({ kind: "checkout", workspace: { root: app } });
		expect(() => planStart(other, { task, main: app })).toThrow(/is not a checkout of app, which cart belongs to/);
	});

	it("makes a worktree on the task's branch at a path that does not exist, and tells its first session", async () => {
		const app = repository("app");
		git(app, "branch", "feat/cart");
		const project = ensureProjectDir(workspaceOf(app));
		const task = await createTask(project, { name: "cart", state: emptyState(), branch: "feat/cart" });
		const path = join(root, "worktrees", "app-cart");
		expect(planStart(path, { task, main: app })).toMatchObject({
			kind: "worktree",
			branch: "feat/cart",
			existing: true,
		});
		const started = await startOnTask(path, { task, main: app }, undefined);
		expect(started.there).toBe(false);
		expect(started.said).toBe(`Start it with: cd ${path} && castro --task cart`);
		expect(workspaceOf(path).projectDir).toBe(project);
		expect(readTask(project, "cart")?.fresh).toEqual([path]);
	});

	it("puts a new task of a git project on a new branch named after it, and a task of another on a new folder", async () => {
		const app = repository("app");
		const project = ensureProjectDir(workspaceOf(app));
		const path = join(root, "app-login");
		expect(planStart(path, { name: "login", project, main: app })).toMatchObject({
			kind: "worktree",
			branch: "login",
			existing: false,
			base: "main",
		});
		await startOnTask(path, { name: "login", goal: "Let people in", project, main: app }, undefined);
		expect(readTask(project, "login")).toMatchObject({ branches: ["login"], fresh: [path] });

		const fresh = join(root, "new", "tool");
		await startOnTask(fresh, { name: "first", goal: "Start it", project: undefined }, undefined);
		expect(existsSync(fresh)).toBe(true);
		expect(readTask(workspaceOf(fresh).projectDir, "first")?.state.sections.goal).toBe("Start it");
	});

	it("starts a task of a project outside git only in its folder", async () => {
		const folder = join(root, "notes");
		mkdirSync(folder);
		const project = ensureProjectDir(workspaceOf(folder));
		const task = await createTask(project, { name: "write", state: emptyState() });
		expect(() => planStart(join(root, "elsewhere"), { task, main: folder })).toThrow(
			/outside git, so it starts in its folder/,
		);
	});

	it("reads ~ as your home folder", () => {
		expect(typedPath("~/projects/x", "/Users/me")).toBe("/Users/me/projects/x");
		expect(typedPath("projects/x", "/Users/me")).toBe("/Users/me/projects/x");
		expect(typedPath("/tmp/x/", "/Users/me")).toBe("/tmp/x");
	});
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseState } from "./task-state.ts";
import {
	asTaskName,
	changeTask,
	createTask,
	deleteTask,
	findTask,
	isStale,
	openTasks,
	readTask,
	renameTask,
	STALE_MS,
	taskFile,
	taskForBranch,
	taskLabel,
	taskNameProblem,
} from "./tasks.ts";

let project: string;

beforeEach(() => {
	project = mkdtempSync(join(tmpdir(), "castro-tasks-"));
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

const state = (text: string) => parseState(text);

describe("a project's tasks", () => {
	it("are created with a name you can type, and kept as Markdown under Castro's header", async () => {
		const task = await createTask(
			project,
			{ name: "restart-command", state: state("## Goal\nKeep the flags."), branch: "fix/restart", session: "s1" },
			Date.parse("2026-12-05T10:00:00Z"),
		);
		const file = readFileSync(taskFile(project, "restart-command"), "utf8");
		expect(file).toBe(
			`---\nid: ${task.id}\nstatus: open\ncreated: 2026-12-05T10:00:00.000Z\nworked: 2026-12-05T10:00:00.000Z\nbranches: ["fix/restart"]\nsessions: ["s1"]\n---\n# restart-command\n\n## Goal\n\nKeep the flags.\n\n## Plan\n\n## Decisions\n\n## Open questions\n\n## Key files\n`,
		);
		expect(readTask(project, "restart-command")).toEqual(task);
		await expect(createTask(project, { name: "restart-command", state: state("") })).rejects.toThrow(
			"The task restart-command exists already",
		);
	});

	it("take only names you can type", () => {
		expect(taskNameProblem("Fix login")).toMatch(/lowercase/);
		expect(taskNameProblem("fix-login")).toBeUndefined();
		expect(asTaskName("  Fix the Login / signup!  ")).toBe("fix-the-login-signup");
	});

	it("are found by their branches, open ones first, and keep their id as they are renamed", async () => {
		const old = await createTask(project, { name: "old", state: state(""), branch: "feat/x" }, 1000);
		await changeTask(project, old.id, (task) => ({ ...task, status: "finished" }));
		const current = await createTask(project, { name: "current", state: state(""), branch: "feat/x" }, 500);
		expect(taskForBranch(project, "feat/x")?.name).toBe("current");
		expect(taskForBranch(project, "main")).toBeUndefined();

		const renamed = await renameTask(project, current.id, "renamed");
		expect(renamed.id).toBe(current.id);
		expect(findTask(project, current.id)?.name).toBe("renamed");
		await expect(renameTask(project, current.id, "old")).rejects.toThrow("A task is named old already");
		expect(openTasks(project).map((task) => task.name)).toEqual(["renamed"]);

		await deleteTask(project, current.id);
		expect(findTask(project, current.id)).toBeUndefined();
	});

	it("show their name with the plan's progress, and go stale after two weeks untouched", async () => {
		const task = await createTask(project, { name: "steps", state: state("## Plan\n- [x] one\n- [ ] two") }, 0);
		expect(taskLabel(task)).toBe("steps 1/2");
		expect(taskLabel({ name: "bare", state: state("") })).toBe("bare");
		expect(isStale(task, STALE_MS - 1)).toBe(false);
		expect(isStale(task, STALE_MS + 1)).toBe(true);
	});

	it("lose no change made at once by several agents", async () => {
		const task = await createTask(project, { name: "busy", state: state("") });
		await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				changeTask(project, task.id, (current) => ({ ...current, sessions: [...current.sessions, `s${index}`] })),
			),
		);
		expect(findTask(project, task.id)?.sessions).toHaveLength(8);
	});
});

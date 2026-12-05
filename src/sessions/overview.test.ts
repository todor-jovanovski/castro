import { describe, expect, it } from "vitest";
import { parseState } from "../tasks/task-state.ts";
import type { Task } from "../tasks/tasks.ts";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";
import { groupByWorkspace, listLines, overviewRows, type ProjectTasks, waitingCount } from "./overview.ts";

function session(
	pid: number,
	workspace: string,
	state: SessionState,
	since: number,
	title?: string,
): OpenSessionRecord {
	return {
		pid,
		started: 0,
		castro: "0.2.0",
		socket: "",
		cwd: workspace,
		workspace,
		session: { id: String(pid), title },
		state,
		since,
		updated: since,
	};
}

describe("groupByWorkspace", () => {
	it("puts what waits for you first: questions, the longest waiting first, then failures and answers, latest first", () => {
		const groups = groupByWorkspace([
			session(1, "/p/api", "working", 10),
			session(2, "/p/api", "idle", 20),
			session(3, "/p/api", "idle", 30),
			session(4, "/p/web", "working", 5),
			session(5, "/p/shop", "waiting", 50),
			session(6, "/p/shop", "waiting", 40),
			session(7, "/p/api", "failed", 1),
		]);
		expect(groups.map((group) => [group.label, group.sessions.map((record) => record.pid)])).toEqual([
			["shop", [6, 5]],
			["api", [7, 3, 2, 1]],
			["web", [4]],
		]);
	});

	it("counts the questions, and lists one line a session", () => {
		const records = [session(1, "/p/api", "waiting", 1, "Fix the login"), session(2, "/p/api", "idle", 2)];
		expect(waitingCount(records)).toBe(1);
		expect(listLines(records)).toEqual([
			"api  /p/api",
			"  waiting   Fix the login  (pid 1)",
			"  idle      New session  (pid 2)",
		]);
	});
});

describe("overviewRows", () => {
	const task = (project: string, id: string, worked: number, branches: string[] = []): Task => ({
		name: id,
		project,
		id,
		status: "open",
		created: 0,
		worked,
		branches,
		ideas: [],
		sessions: [],
		fresh: [],
		state: parseState(`## Goal\nDo ${id}\n## Plan\n- [x] one\n- [ ] two`),
	});

	it("lists each project's tasks no session works on below its last workspace, then projects with only tasks", () => {
		const api = {
			...session(1, "/p/api", "idle", 10),
			project: "/c/api",
			task: { id: "busy", name: "busy", label: "busy" },
		};
		const feature = { ...session(2, "/p/api-feature", "waiting", 5), project: "/c/api" };
		const web = { ...session(3, "/p/web", "working", 1), project: "/c/web" };
		const projects: ProjectTasks[] = [
			{
				project: "/c/api",
				label: "api",
				main: "/p/api",
				tasks: [task("/c/api", "busy", 3), task("/c/api", "idle", 2)],
			},
			{ project: "/c/web", label: "web", tasks: [] },
			{ project: "/c/shop", label: "shop", main: "/p/shop", tasks: [task("/c/shop", "cart", 1, ["feat/cart"])] },
		];
		const rows = overviewRows([api, feature, web], projects).map((row) =>
			row.kind === "session"
				? `session ${row.record.pid}`
				: row.kind === "task"
					? `task ${row.task.id}`
					: `${row.kind} ${row.label}`,
		);
		expect(rows).toEqual([
			"workspace api-feature",
			"session 2",
			"workspace api",
			"session 1",
			"task idle",
			"workspace web",
			"session 3",
			"project shop",
			"task cart",
		]);
		expect(listLines([web], projects)).toEqual([
			"web  /p/web",
			"  working   New session  (pid 3)",
			"api  /p/api",
			"  task      busy 1/2  — Do busy",
			"  task      idle 1/2  — Do idle",
			"shop  /p/shop",
			"  task      cart 1/2  — Do cart",
		]);
	});
});

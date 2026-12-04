import { describe, expect, it } from "vitest";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";
import { groupByWorkspace, listLines, waitingCount } from "./overview.ts";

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

import { describe, expect, it } from "vitest";
import type { OpenSessionRecord } from "../sessions/open-sessions.ts";
import { CHANGING_MS, othersChanging } from "./second-writer.ts";

function record(pid: number, workspace: string, changed?: number): OpenSessionRecord {
	return {
		pid,
		started: 1,
		castro: "0.1.3",
		socket: `/tmp/${pid}.sock`,
		cwd: workspace,
		workspace,
		session: { id: `s${pid}` },
		state: "idle",
		since: 0,
		updated: 0,
		changed,
	};
}

describe("othersChanging", () => {
	it("is the other sessions in the checkout that changed files lately", () => {
		const now = 10 * CHANGING_MS;
		const records = [
			record(1, "/work/app", now - 1000),
			record(2, "/work/app", now - 1000),
			record(3, "/work/app", now - CHANGING_MS - 1),
			record(4, "/work/app"),
			record(5, "/work/app-feature", now),
		];
		expect(othersChanging(records, { pid: 1, workspace: "/work/app" }, now).map((other) => other.pid)).toEqual([2]);
	});
});

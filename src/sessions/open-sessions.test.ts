import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	Liveness,
	type OpenSessionRecord,
	openSessionPaths,
	openSessions,
	removeOpenSession,
	writeOpenSession,
} from "./open-sessions.ts";

const homes: string[] = [];
afterEach(() => {
	for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
	const dir = mkdtempSync("/tmp/castro-u-");
	homes.push(dir);
	return dir;
}

function record(pid: number, started = 1000): OpenSessionRecord {
	return {
		pid,
		started,
		castro: "0.2.0",
		socket: `/tmp/session-${pid}.sock`,
		cwd: "/w",
		workspace: "/w",
		session: { id: `s${pid}` },
		state: "idle",
		since: started,
		updated: started,
	};
}

describe("openSessions", () => {
	it("lists the records of live agents and forgets those whose agent is gone", () => {
		const dir = home();
		writeOpenSession(record(101), dir);
		writeOpenSession(record(102), dir);
		const liveness = new Liveness(
			(pid) => pid === 101,
			() => true,
		);
		expect(openSessions(dir, liveness).map((open) => open.pid)).toEqual([101]);
		expect(existsSync(openSessionPaths(102, dir).record)).toBe(false);
	});

	it("asks what a pid runs once, then only whether it still exists", () => {
		const dir = home();
		writeOpenSession(record(101), dir);
		let asked = 0;
		let exists = true;
		const liveness = new Liveness(
			() => {
				asked++;
				return true;
			},
			() => exists,
		);
		openSessions(dir, liveness);
		openSessions(dir, liveness);
		expect(asked).toBe(1);
		exists = false;
		expect(openSessions(dir, liveness)).toEqual([]);
	});

	it("skips what is not a record, and leaves a record a new agent with the same pid wrote", () => {
		const dir = home();
		writeOpenSession(record(101), dir);
		writeFileSync(join(dir, ".castro", "open-sessions", "notes.txt"), "not a record");
		writeFileSync(join(dir, ".castro", "open-sessions", "103.json"), "{ half");
		expect(openSessions(dir, new Liveness(() => true))).toHaveLength(1);
		removeOpenSession(101, dir);
		expect(openSessions(dir, new Liveness(() => true))).toEqual([]);
	});
});

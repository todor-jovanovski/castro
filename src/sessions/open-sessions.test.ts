import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	confirmOpenSessions,
	Liveness,
	type OpenSessionRecord,
	openSessionPaths,
	openSessions,
	processFacts,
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

/** What ps would say: the pids given run castro, started at a time. */
function castros(pids: number[], started = 0) {
	let asked = 0;
	const facts = async (asking: readonly number[]) => {
		asked++;
		return new Map(asking.filter((pid) => pids.includes(pid)).map((pid) => [pid, { command: "castro", started }]));
	};
	return { facts, asked: () => asked };
}

describe("openSessions", () => {
	it("lists the records whose process exists, and forgets the others at once", () => {
		const dir = home();
		writeOpenSession(record(101), dir);
		writeOpenSession(record(102), dir);
		const liveness = new Liveness(castros([]).facts, (pid) => pid === 101);
		expect(openSessions(dir, liveness).map((open) => open.pid)).toEqual([101]);
		expect(existsSync(openSessionPaths(102, dir).record)).toBe(false);
	});

	it("confirms each agent once, all in one ask, and forgets a pid another program reused", async () => {
		const dir = home();
		writeOpenSession(record(101, 5000), dir);
		writeOpenSession(record(102, 5000), dir);
		writeOpenSession(record(103, 5000), dir);
		// castros that started at 5000 run as 101 and 103; 102 is some other program now.
		const ps = castros([101, 103], 5000);
		const liveness = new Liveness(ps.facts, () => true);
		expect(await confirmOpenSessions(dir, liveness)).toBe(true);
		expect(ps.asked()).toBe(1);
		expect(openSessions(dir, liveness).map((open) => open.pid)).toEqual([101, 103]);
		// A record written before the castro that has its pid now started is an earlier agent's.
		writeOpenSession(record(103, 2000), dir);
		expect(await confirmOpenSessions(dir, liveness)).toBe(true);
		expect(openSessions(dir, liveness).map((open) => open.pid)).toEqual([101]);
		expect(await confirmOpenSessions(dir, liveness)).toBe(false);
		expect(ps.asked()).toBe(2);
	});

	it("forgets no agent when ps tells nothing, and asks again", async () => {
		const dir = home();
		writeOpenSession(record(101, 5000), dir);
		let asked = 0;
		const liveness = new Liveness(
			async () => {
				asked++;
				return undefined;
			},
			() => true,
		);
		expect(await confirmOpenSessions(dir, liveness)).toBe(false);
		expect(openSessions(dir, liveness).map((open) => open.pid)).toEqual([101]);
		expect(await confirmOpenSessions(dir, liveness)).toBe(false);
		expect(asked).toBe(2);
	});

	it("skips what is not a record, and leaves a record a new agent with the same pid wrote", () => {
		const dir = home();
		writeOpenSession(record(101), dir);
		writeFileSync(join(dir, ".castro", "open-sessions", "notes.txt"), "not a record");
		writeFileSync(join(dir, ".castro", "open-sessions", "103.json"), "{ half");
		const liveness = new Liveness(castros([101]).facts, () => true);
		expect(openSessions(dir, liveness)).toHaveLength(1);
		removeOpenSession(101, dir);
		expect(openSessions(dir, liveness)).toEqual([]);
	});
});

describe("processFacts", () => {
	it("says what a live pid runs and since when, in one ps, and leaves out one that is gone", async () => {
		const gone = spawnSync("/usr/bin/true").pid ?? 0;
		const facts = await processFacts([process.pid, gone]);
		expect(facts?.get(process.pid)?.command).toBeTruthy();
		expect(facts?.get(process.pid)?.started).toBeLessThanOrEqual(Date.now());
		expect(facts?.has(gone)).toBe(false);
	});
});

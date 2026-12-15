import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunRecord } from "./records.ts";
import { lineMatcher } from "./runs.ts";

const folders: string[] = [];

afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function runWithLog(): RunRecord {
	const folder = mkdtempSync(join(tmpdir(), "castro-runs-"));
	folders.push(folder);
	const log = join(folder, "output.log");
	writeFileSync(log, "");
	return { log } as RunRecord;
}

describe("a wait for a line of a run's output", () => {
	it("finds the first matching line as the run writes it, the line it is writing too, without its colors", () => {
		const record = runWithLog();
		const matching = lineMatcher(/listening on \d+/);
		expect(matching(record)).toBeUndefined();
		appendFileSync(record.log, "starting\nbuilding\n");
		expect(matching(record)).toBeUndefined();
		appendFileSync(record.log, "\x1b[32mlistening on 5173\x1b[0m");
		expect(matching(record)).toBe("listening on 5173");
		appendFileSync(record.log, "\nlistening on 5174\n");
		expect(matching(record)).toBe("listening on 5173");
	});

	it("starts over on the log a restart writes", () => {
		const record = runWithLog();
		const matching = lineMatcher(/^ready$/);
		appendFileSync(record.log, `${"x".repeat(100)}\n`);
		expect(matching(record)).toBeUndefined();
		renameSync(record.log, `${record.log}.previous`);
		writeFileSync(record.log, `${"y".repeat(200)}\nready\n`);
		expect(matching(record)).toBe("ready");
	});
});

import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanSessions } from "./scan.ts";
import { SessionIndex, sessionIndexFile } from "./session-index.ts";

const line = (entry: object) => `${JSON.stringify(entry)}\n`;
const header = (id: string, cwd: string, minute: number) =>
	line({ type: "session", id, cwd, timestamp: new Date(Date.UTC(2026, 11, 5, 9, minute)).toISOString() });
const edit = (id: string, path: string, minute: number) =>
	line({
		type: "message",
		timestamp: new Date(Date.UTC(2026, 11, 5, 9, minute)).toISOString(),
		message: { role: "assistant", content: [{ type: "toolCall", id, name: "edit", arguments: { path } }] },
	});

function setup() {
	const home = mkdtempSync(join(tmpdir(), "castro-scan-"));
	const sessionsDir = join(home, ".castro", "agent", "sessions");
	const dir = join(sessionsDir, "--w-shop--");
	mkdirSync(dir, { recursive: true });
	const projectOf = (cwd: string) => `/projects/${cwd.split("/").at(-1)}`;
	return { home, sessionsDir, dir, projectOf };
}

function recent(home: string, project: string, exclude?: string) {
	const index = SessionIndex.open(home);
	try {
		return index.recent(project, { exclude, limit: 8 });
	} finally {
		index.close();
	}
}

describe("the scan of pi's session files", () => {
	it("indexes the sessions that did something, by project, the latest first", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		writeFileSync(join(dir, "a.jsonl"), header("a", "/w/shop", 0) + edit("e1", "/w/shop/a.ts", 1));
		writeFileSync(join(dir, "b.jsonl"), header("b", "/w/shop", 10) + edit("e2", "/w/shop/b.ts", 11));
		writeFileSync(join(dir, "c.jsonl"), header("c", "/w/shop", 20));
		writeFileSync(join(dir, "d.jsonl"), header("d", "/w/blog", 30) + edit("e3", "/w/blog/d.ts", 31));
		const first = await scanSessions({ home, sessionsDir, projectOf });
		expect(first).toMatchObject({ files: 4, read: 4 });
		expect(recent(home, "/projects/shop").map((session) => session.id)).toEqual(["b", "a"]);
		expect(recent(home, "/projects/shop", "b").map((session) => session.id)).toEqual(["a"]);
		expect(recent(home, "/projects/blog")[0]?.digest.facts.files).toEqual(["/w/blog/d.ts"]);
	});

	it("reads only what a file gained, and a line pi is still writing once it is whole", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		const file = join(dir, "a.jsonl");
		writeFileSync(file, header("a", "/w/shop", 0) + edit("e1", "/w/shop/a.ts", 1));
		await scanSessions({ home, sessionsDir, projectOf });
		const again = await scanSessions({ home, sessionsDir, projectOf });
		expect(again).toMatchObject({ files: 1, read: 0, bytes: 0 });

		const next = edit("e2", "/w/shop/b.ts", 2);
		appendFileSync(file, next.slice(0, 20));
		const partly = await scanSessions({ home, sessionsDir, projectOf });
		expect(partly.bytes).toBe(0);
		appendFileSync(file, next.slice(20));
		const whole = await scanSessions({ home, sessionsDir, projectOf });
		expect(whole.bytes).toBe(Buffer.byteLength(next));
		expect(recent(home, "/projects/shop")[0]?.digest.facts.files).toEqual(["/w/shop/a.ts", "/w/shop/b.ts"]);
	});

	it("reads a file written again from its start", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		const file = join(dir, "a.jsonl");
		writeFileSync(file, header("a", "/w/shop", 0) + edit("e1", "/w/shop/a.ts", 1) + edit("e2", "/w/shop/b.ts", 2));
		await scanSessions({ home, sessionsDir, projectOf });
		writeFileSync(file, header("a", "/w/shop", 0) + edit("e3", "/w/shop/c.ts", 3));
		await scanSessions({ home, sessionsDir, projectOf });
		expect(recent(home, "/projects/shop")[0]?.digest.facts.files).toEqual(["/w/shop/c.ts"]);
	});

	it("skips the long output of tools whose results do not matter, and still reads what does", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		const big = "x".repeat(100_000);
		writeFileSync(
			join(dir, "a.jsonl"),
			header("a", "/w/shop", 0) +
				line({
					type: "message",
					timestamp: new Date().toISOString(),
					message: {
						role: "assistant",
						content: [
							{ type: "toolCall", id: "r1", name: "read", arguments: { path: "/w/shop/big.ts" } },
							{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "git commit -m x" } },
						],
					},
				}) +
				line({
					type: "message",
					message: { role: "toolResult", toolCallId: "r1", content: [{ type: "text", text: big }] },
				}) +
				line({
					type: "message",
					message: {
						role: "toolResult",
						toolCallId: "b1",
						content: [{ type: "text", text: `${big}\n[main 1234567] x` }],
					},
				}),
		);
		await scanSessions({ home, sessionsDir, projectOf });
		expect(recent(home, "/projects/shop")[0]?.digest.facts.commits).toEqual(["1234567 x"]);
	});

	it("forgets the sessions whose files are gone", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		writeFileSync(join(dir, "a.jsonl"), header("a", "/w/shop", 0) + edit("e1", "/w/shop/a.ts", 1));
		writeFileSync(join(dir, "b.jsonl"), header("b", "/w/shop", 10) + edit("e2", "/w/shop/b.ts", 11));
		await scanSessions({ home, sessionsDir, projectOf });
		rmSync(join(dir, "a.jsonl"));
		await scanSessions({ home, sessionsDir, projectOf });
		expect(recent(home, "/projects/shop").map((session) => session.id)).toEqual(["b"]);
	});

	it("starts the index afresh when its file is damaged", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		writeFileSync(join(dir, "a.jsonl"), header("a", "/w/shop", 0) + edit("e1", "/w/shop/a.ts", 1));
		mkdirSync(dirname(sessionIndexFile(home)), { recursive: true });
		writeFileSync(sessionIndexFile(home), "not a database ".repeat(100));
		await scanSessions({ home, sessionsDir, projectOf });
		expect(recent(home, "/projects/shop").map((session) => session.id)).toEqual(["a"]);
	});

	it("leaves a file it cannot read for the next scan, and goes on", async () => {
		const { home, sessionsDir, dir, projectOf } = setup();
		writeFileSync(join(dir, "a.jsonl"), header("a", "/w/shop", 0) + edit("e1", "/w/shop/a.ts", 1));
		writeFileSync(join(dir, "b.jsonl"), "not json\n{}\n");
		const scanned = await scanSessions({ home, sessionsDir, projectOf });
		expect(scanned.read).toBe(2);
		expect(recent(home, "/projects/shop").map((session) => session.id)).toEqual(["a"]);
	});
});

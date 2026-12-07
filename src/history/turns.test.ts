import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BACKGROUND_MESSAGE, HANDOFF_MESSAGE, HANDOFF_REQUEST } from "./entries.ts";
import { readTurns, searchableText, type Turn, turnLine, turnsAround, turnsOf } from "./turns.ts";

const at = "2026-12-05T09:00:00.000Z";
const message = (id: string, message: object) => ({ type: "message", id, timestamp: at, message });

describe("what session history searches and shows of an entry", () => {
	it("is your message, without the location line Castro added", () => {
		const entry = message("u1", {
			role: "user",
			content: [{ type: "text", text: "Why does /restart lose the model?\n\nEditor: src/agent/restart.ts:12:4" }],
		});
		expect(turnsOf(entry)).toEqual([
			{ entry: "u1", time: Date.parse(at), kind: "you", text: "Why does /restart lose the model?" },
		]);
	});

	it("is the agent's text and its calls' short arguments, but not its thinking nor a file's content", () => {
		const entry = message("a1", {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "a secret plan" },
				{ type: "text", text: "Running the suite." },
				{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "npm run check", timeout: 300 } },
				{ type: "toolCall", id: "c2", name: "write", arguments: { path: "src/a.ts", content: "x".repeat(400) } },
				{ type: "toolCall", id: "c3", name: "web_search", arguments: '{"queries":["sqlite fts5","porter"]}' },
			],
		});
		expect(turnsOf(entry).map((turn) => [turn.kind, turn.text])).toEqual([
			["agent", "Running the suite."],
			["call", "bash: npm run check"],
			["call", "write: src/a.ts"],
			["call", "web_search: sqlite fts5 · porter"],
		]);
		expect(searchableText(entry)).not.toContain("secret");
	});

	it("is the start and end of a tool's output, but none of read's or history's", () => {
		const output = `first line\n${"x".repeat(5000)}\nError: connection reset by peer`;
		const result = (toolName: string) =>
			message("r1", { role: "toolResult", toolCallId: "c1", toolName, content: [{ type: "text", text: output }] });
		const [turn] = turnsOf(result("bash"));
		expect(turn?.kind).toBe("output");
		expect(turn?.text.startsWith("first line")).toBe(true);
		expect(turn?.text.endsWith("Error: connection reset by peer")).toBe(true);
		expect(turn?.text.length).toBeLessThan(2100);
		expect(turnsOf(result("read"))).toEqual([]);
		expect(turnsOf(result("history"))).toEqual([]);
	});

	it("is a command you ran, the handoff a session starts from and a background command's end, but not the handoff's request", () => {
		expect(
			turnsOf(message("s1", { role: "bashExecution", command: "git push", output: "rejected", exitCode: 1 })),
		).toMatchObject([{ kind: "shell", text: "git push\nrejected", failed: true }]);
		expect(
			turnsOf({ type: "custom_message", id: "h1", customType: HANDOFF_MESSAGE, content: "## What I was doing\nX" }),
		).toMatchObject([{ kind: "handoff", text: "## What I was doing\nX" }]);
		expect(
			turnsOf({
				type: "custom_message",
				id: "b1",
				customType: BACKGROUND_MESSAGE,
				content: "bg1 exited",
				details: { id: "bg1", command: "npm test", state: "exited", said: "exited with code 1", tail: "1 failed" },
			}),
		).toMatchObject([{ kind: "background", text: "npm test exited with code 1\n1 failed", failed: true }]);
		expect(turnsOf({ type: "custom_message", id: "q1", customType: HANDOFF_REQUEST, content: "Hand off" })).toEqual([]);
		expect(turnsOf({ type: "model_change", id: "m1" })).toEqual([]);
	});

	it("reads every turn of a session file, passing over a line that is not whole", async () => {
		const file = join(mkdtempSync(join(tmpdir(), "castro-turns-")), "s.jsonl");
		writeFileSync(
			file,
			[
				JSON.stringify({ type: "session", id: "s", cwd: "/w" }),
				JSON.stringify(message("u1", { role: "user", content: "Hi" })),
				'{"type":"message"',
				JSON.stringify(message("a1", { role: "assistant", content: [{ type: "text", text: "Hello" }] })),
			].join("\n"),
		);
		expect((await readTurns(file)).map((turn) => turn.text)).toEqual(["Hi", "Hello"]);
	});
});

describe("the turns around an entry", () => {
	const turns: Turn[] = Array.from({ length: 30 }, (_, index) => ({
		entry: `e${index}`,
		kind: index % 2 === 0 ? "you" : "agent",
		text: `turn ${index} ${"·".repeat(80)}`,
	}));

	it("take a third of the room before it and the rest after, naming where reading goes on", () => {
		const window = turnsAround(turns, "e15", 1000, 600);
		const entries = window?.turns.map((turn) => turn.entry) ?? [];
		expect(entries).toContain("e15");
		expect(entries.indexOf("e15")).toBeGreaterThan(0);
		expect(entries.indexOf("e15")).toBeLessThan(entries.length / 2);
		const used = window?.turns.reduce((sum, turn) => sum + turnLine(turn, 600).length + 1, 0) ?? 0;
		expect(used).toBeLessThanOrEqual(1000);
		expect(window?.before).toBe(`e${Number(entries[0]?.slice(1)) - 1}`);
		expect(window?.after).toBe(`e${Number(entries.at(-1)?.slice(1)) + 1}`);
	});

	it("fill the room from before when the entry is near the end, and name no more past either end", () => {
		const window = turnsAround(turns, "e29", 1000, 600);
		expect(window?.turns.at(-1)?.entry).toBe("e29");
		expect(window?.after).toBeUndefined();
		expect(turnsAround(turns, "e0", 100_000, 600)).toMatchObject({ turns: { length: 30 } });
		expect(turnsAround(turns, "e0", 100_000, 600)?.before).toBeUndefined();
		expect(turnsAround(turns, "nope", 1000, 600)).toBeUndefined();
	});
});

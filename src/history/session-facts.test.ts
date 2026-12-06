import { describe, expect, it } from "vitest";
import { BACKGROUND_MESSAGE, BACKGROUND_STARTED, TASK_ENTRY } from "./entries.ts";
import { didSomething, digestOf, emptyDigest, factsText, readEntry, sessionLine } from "./session-facts.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 5, 10, minute)).toISOString();

function assistant(minute: number, ...calls: { id: string; name: string; arguments: object }[]) {
	return {
		type: "message",
		timestamp: at(minute),
		message: { role: "assistant", content: calls.map((call) => ({ type: "toolCall", ...call })) },
	};
}

function result(minute: number, toolCallId: string, text: string, extra: object = {}) {
	return {
		type: "message",
		timestamp: at(minute),
		message: { role: "toolResult", toolCallId, toolName: "bash", content: [{ type: "text", text }], ...extra },
	};
}

const session = [
	{
		type: "session",
		id: "01a1639c-ebb9-765d-80eb-8add417b1888",
		timestamp: at(0),
		cwd: "/w/shop",
		parentSession: "/s/a.jsonl",
	},
	{
		type: "message",
		timestamp: at(1),
		message: { role: "user", content: [{ type: "text", text: "Fix the login form\n\nEditor: src/login.ts:3:1" }] },
	},
	{ type: "custom", customType: TASK_ENTRY, timestamp: at(1), data: { id: "t1", name: "fix-login" } },
	assistant(
		2,
		{ id: "c1", name: "edit", arguments: { path: "/w/shop/src/login.ts" } },
		{ id: "c2", name: "write", arguments: { path: "/w/shop/src/form.ts" } },
		{ id: "c3", name: "bash", arguments: { command: "npm test" } },
		{ id: "c4", name: "task", arguments: { action: "update", line: "Fixed the login form's validation" } },
	),
	result(3, "c3", "12 passed", { structuredContent: { exit_code: 0 } }),
	assistant(4, { id: "c5", name: "bash", arguments: { command: "npm run lint" } }),
	result(5, "c5", "1 error\n\nCommand exited with code 1", { isError: true }),
	assistant(6, { id: "c6", name: "bash", arguments: { command: 'git commit -qm "Fix login"' } }),
	result(7, "c6", "[fix/login 3f9a1c2e] Fix login\n 2 files changed"),
	assistant(8, { id: "c7", name: "bash", arguments: { command: "gh pr create --fill" } }),
	result(9, "c7", "https://github.com/acme/shop/pull/42\n"),
	assistant(10, { id: "c8", name: "bash", arguments: { command: "npm run check", run_in_background: true } }),
	result(10, "c8", `${BACKGROUND_STARTED}bg1; its end will reach you as a message.`),
	{
		type: "custom_message",
		customType: BACKGROUND_MESSAGE,
		timestamp: at(12),
		details: { id: "bg1", command: "npm run check", state: "exited", said: "exited with code 0 after 2m", tail: "" },
	},
	{
		type: "message",
		timestamp: at(13),
		message: { role: "bashExecution", command: "git status", output: "clean", exitCode: 0, cancelled: false },
	},
	{ type: "session_info", timestamp: at(14), name: "Login form" },
];

describe("a session's digest", () => {
	const digest = digestOf(session);

	it("knows the session, its task, title and line", () => {
		expect(digest).toMatchObject({
			id: "01a1639c-ebb9-765d-80eb-8add417b1888",
			cwd: "/w/shop",
			parent: "/s/a.jsonl",
			started: Date.parse(at(0)),
			active: Date.parse(at(14)),
			name: "Login form",
			prompt: "Fix the login form",
			line: "Fixed the login form's validation",
			tasks: ["t1"],
			pending: {},
		});
	});

	it("collects the files, commands, commits and pull requests, with how each command ended", () => {
		expect(digest.facts).toEqual({
			files: ["/w/shop/src/login.ts", "/w/shop/src/form.ts"],
			fileCount: 2,
			commands: [
				{ command: "npm test", exit: 0, failed: false },
				{ command: "npm run lint", exit: 1, failed: true },
				{ command: 'git commit -qm "Fix login"', exit: 0, failed: false },
				{ command: "gh pr create --fill", exit: 0, failed: false },
				{ command: "npm run check", exit: 0, failed: false },
				{ command: "git status", exit: 0, failed: false },
			],
			commandCount: 6,
			failedCount: 1,
			commits: ["3f9a1c2 Fix login"],
			pullRequests: ["https://github.com/acme/shop/pull/42"],
		});
	});

	it("reads on from where it stopped, as a scan of a growing file does", () => {
		const partial = emptyDigest();
		for (const entry of session.slice(0, 5)) readEntry(partial, entry);
		const resumed = JSON.parse(JSON.stringify(partial));
		for (const entry of session.slice(5)) readEntry(resumed, entry);
		expect(resumed).toEqual(digest);
	});

	it("keeps its lists capped however long the session runs", () => {
		const long = emptyDigest();
		for (let i = 0; i < 300; i++) {
			readEntry(long, assistant(1, { id: `e${i}`, name: "edit", arguments: { path: `/w/f${i}.ts` } }));
			readEntry(long, assistant(1, { id: `b${i}`, name: "bash", arguments: { command: `echo ${i}` } }));
			readEntry(long, result(1, `b${i}`, `${i}`));
		}
		expect(long.facts.files).toHaveLength(50);
		expect(long.facts.files.at(-1)).toBe("/w/f299.ts");
		expect(long.facts.fileCount).toBe(300);
		expect(long.facts.commands).toHaveLength(8);
		expect(long.facts.commandCount).toBe(300);
		expect(JSON.stringify(long).length).toBeLessThan(4000);
	});

	it("says what the session did as a few lines, its paths within the working folder", () => {
		expect(factsText(digest.facts, "/w/shop")).toBe(
			[
				"- Files changed (2): src/form.ts, src/login.ts",
				"- Commits: 3f9a1c2 Fix login",
				"- Pull requests: https://github.com/acme/shop/pull/42",
				'- Commands (6 run, 1 failed), the last 6: `npm test` (exit 0); `npm run lint` (exit 1); `git commit -qm "Fix login"` (exit 0); `gh pr create --fill` (exit 0); `npm run check` (exit 0); `git status` (exit 0)',
			].join("\n"),
		);
	});

	it("has the agent's line, or one Castro builds from the title and what the session did", () => {
		expect(sessionLine(digest)).toBe("Fixed the login form's validation");
		expect(sessionLine({ ...digest, line: undefined })).toBe("Login form (2 files, 1 commit, PR #42)");
		expect(sessionLine({ ...digest, line: undefined, name: undefined })).toBe(
			"Fix the login form (2 files, 1 commit, PR #42)",
		);
	});

	it("did something when it changed files, committed, opened a pull request, or the agent wrote its line", () => {
		expect(didSomething(digest)).toBe(true);
		const looked = digestOf([
			session[0],
			session[1],
			assistant(2, { id: "r", name: "read", arguments: { path: "/a" } }),
		]);
		expect(didSomething(looked)).toBe(false);
		expect(didSomething({ ...looked, line: "Explained the login flow" })).toBe(true);
	});
});

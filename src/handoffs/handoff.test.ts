import { describe, expect, it } from "vitest";
import { parseFrontMatter } from "../tasks/front-matter.ts";
import { estimateTokens, parseState } from "../tasks/task-state.ts";
import type { Task } from "../tasks/tasks.ts";
import {
	AWAY_MS,
	compactionSummary,
	continuedMessage,
	cutMiddle,
	EXCHANGE_TOKEN_CAP,
	effectiveThreshold,
	HANDOFF_TOKEN_CAP,
	handoffFromAnswer,
	handoffPrompt,
	idleHandoffDue,
	idleHandoffTimes,
	renderHandoffFile,
	worthRenewing,
} from "./handoff.ts";

const ID = "01a1639c-ebb9-765d-80eb-8add417b1888";

describe("a handoff", () => {
	it("asks for the task state, the session's line, then the handoff alone under its four headings", () => {
		const prompt = handoffPrompt({ reason: "threshold", tokens: 312_400, threshold: 300_000, hasTask: true });
		expect(prompt).toContain("grown to 312k tokens, past its handoff threshold of 300k");
		expect(prompt).toContain("First bring the task state up to date with the task tool");
		expect(prompt).toContain("## What I was doing\n## Where things stand\n## What comes next\n## Watch out for");
		expect(handoffPrompt({ reason: "asked", hasTask: false, focus: "the flaky test" })).toContain(
			"The user asks the continued session to focus on: the flaky test",
		);
		expect(handoffPrompt({ reason: "idle", awayMinutes: 32, hasTask: false })).toContain(
			"The user has been away for 32 minutes and this session's prompt cache is about to expire",
		);
		expect(handoffPrompt({ reason: "switch", tokens: 142_000, account: "work-claude", hasTask: false })).toContain(
			"The user moves this session to the account work-claude, which would read this whole context of 142k tokens again without its prompt cache",
		);
	});

	it("for a switch, says which account the continued session goes on with", () => {
		const source = { id: ID, reason: "switch" as const, tokens: 142_000, account: "work-claude" };
		expect(continuedMessage(source, "## What I was doing\nX", "", { user: false, answer: false })).toMatch(
			/^This session carries on from session 01a1639c-ebb9, which handed off as the user moved it to the account work-claude\. Its handoff:/,
		);
		expect(parseFrontMatter(renderHandoffFile(source, "## X", "", 0)).header).toMatchObject({
			reason: "switch",
			account: "work-claude",
		});
	});

	it("after a limit, asks where the work stopped, and says the continued session carries it on", () => {
		const limit = "personal hit its 5-hour limit, which resets at 15:00, in 2h 13m";
		const prompt = handoffPrompt({ reason: "limit", tokens: 142_000, account: "work-claude", limit, hasTask: false });
		expect(prompt).toContain(
			"This session stopped in the middle of its work as personal hit its 5-hour limit, which resets at 15:00, in 2h 13m. The user moves it to the account work-claude, which you now run on",
		);
		expect(prompt).toContain("Say exactly where it stopped and what the next step was.");
		const source = { id: ID, reason: "limit" as const, tokens: 142_000, account: "work-claude", limit };
		expect(continuedMessage(source, "## What I was doing\nX", "", { user: true, answer: false })).toMatch(
			/^This session carries on from session 01a1639c-ebb9, which stopped in the middle of its work as personal hit its 5-hour limit, .*, and handed off as the user moved it to the account work-claude\. Its handoff:/,
		);
		expect(parseFrontMatter(renderHandoffFile(source, "## X", "", 0)).header).toMatchObject({
			reason: "limit",
			account: "work-claude",
			limit,
		});
	});

	it("is the answer from its first heading on, cut in the middle past its cap", () => {
		expect(handoffFromAnswer("Here it is:\n\n## What I was doing\nX", ID)).toBe("## What I was doing\nX");
		const long = handoffFromAnswer(`## What I was doing\n${"word ".repeat(20_000)}\n## Watch out for\nY`, ID);
		expect(estimateTokens(long)).toBeLessThan(HANDOFF_TOKEN_CAP + 50);
		expect(long).toMatch(/^## What I was doing/);
		expect(long).toMatch(/## Watch out for\nY$/);
		expect(long).toContain("characters cut here; the whole of it is in session 01a1639c-ebb9");
	});

	it("is what a continued session starts from, with the facts and what follows", () => {
		const text = continuedMessage(
			{ id: ID, reason: "idle", focus: "the release" },
			"## What I was doing\nX",
			"- Commits: 3f9a1c2 Fix login",
			{ user: true, answer: true },
		);
		expect(text).toBe(
			[
				"This session carries on from session 01a1639c-ebb9, which handed off while the user was away, before its prompt cache expired. Its handoff:",
				"## What I was doing\nX",
				"## What Castro collected",
				"- Commits: 3f9a1c2 Fix login",
				"The history tool reads session 01a1639c-ebb9 for what this leaves out.",
				"The user asked this session to focus on: the release",
				"The user's last message and your last answer follow, as they were.",
			].join("\n\n"),
		);
	});

	it("is kept as Markdown with who wrote it and why", () => {
		const file = renderHandoffFile(
			{ id: ID, file: "/s/a.jsonl", reason: "threshold", tokens: 312_400, task: "login" },
			"## What I was doing\nX",
			"- Commits: 3f9a1c2 Fix login",
			Date.UTC(2026, 11, 5),
		);
		const { header, body } = parseFrontMatter(file);
		expect(header).toEqual({
			session: ID,
			file: "/s/a.jsonl",
			task: "login",
			reason: "threshold",
			tokens: "312400",
			written: "2026-12-05T00:00:00.000Z",
		});
		expect(body).toBe("## What I was doing\nX\n\n## What Castro collected\n\n- Commits: 3f9a1c2 Fix login\n");
	});

	it("leaves each message of the last exchange whole up to its cap", () => {
		expect(cutMiddle("short", EXCHANGE_TOKEN_CAP, "x")).toEqual({ text: "short", cut: false });
		const cut = cutMiddle("a".repeat(50_000), EXCHANGE_TOKEN_CAP, "the whole of it is in session x");
		expect(cut.cut).toBe(true);
		expect(estimateTokens(cut.text)).toBeLessThan(EXCHANGE_TOKEN_CAP + 30);
	});
});

describe("the threshold", () => {
	it("is the setting, lowered for a model whose window cannot hold it with room to spare", () => {
		expect(effectiveThreshold(300_000, 1_000_000)).toBe(300_000);
		expect(effectiveThreshold(300_000, 200_000)).toBe(150_000);
		expect(effectiveThreshold(300_000, undefined)).toBe(300_000);
	});
});

describe("a context worth renewing", () => {
	it("is past the idle handoff's size, which the threshold caps", () => {
		expect(worthRenewing({ tokens: 100_000, idleThreshold: 100_000, threshold: 300_000 })).toBe(true);
		expect(worthRenewing({ tokens: 99_000, idleThreshold: 100_000, threshold: 300_000 })).toBe(false);
		expect(worthRenewing({ tokens: 90_000, idleThreshold: 100_000, threshold: 80_000 })).toBe(true);
	});
});

describe("compaction's summary", () => {
	it("is the task state now, with what Castro collected", () => {
		const task = { name: "login", state: parseState("## Goal\nFix login\n## Plan\n- [x] a") } as Task;
		expect(compactionSummary(task, "- Files changed (1): a.ts")).toBe(
			[
				"The earlier part of this session was compacted to fit the model's context window. Its task login holds what it was doing; its task state now:",
				"## Goal\nFix login\n\n## Plan\n- [x] a",
				"## What Castro collected",
				"- Files changed (1): a.ts",
			].join("\n\n"),
		);
	});
});

describe("the idle handoff", () => {
	const MINUTE = 60_000;
	const state = { settledAt: 0, tokens: 150_000, idleThreshold: 100_000, threshold: 300_000, typing: false };

	/** When the handoff comes after a run at 0, as pi refreshes the cache every 90% of its lifetime until its limit. */
	function handsOffAt(ttl: number, warmsFor: number): number | undefined {
		let requestAt = 0;
		for (let refresh = 0.9 * ttl; refresh <= warmsFor; refresh += 0.9 * ttl) requestAt = refresh;
		const { expiry, due } = idleHandoffTimes(requestAt, ttl);
		return idleHandoffDue({ ...state, now: due, expiry }) ? due : undefined;
	}

	it("comes just before the cache expires once pi stops keeping it warm, about half an hour after the run", () => {
		const at = handsOffAt(5 * MINUTE, 30 * MINUTE);
		expect(at).toBeDefined();
		expect((at ?? 0) / MINUTE).toBeGreaterThan(30);
		expect((at ?? 0) / MINUTE).toBeLessThan(35);
	});

	it("comes before the hour-long cache's expiry, which pi does not warm while idle", () => {
		expect((handsOffAt(60 * MINUTE, 30 * MINUTE) ?? 0) / MINUTE).toBeCloseTo(59.75, 1);
	});

	it("never comes for a cache pi does not keep warm, which expires too soon to take you for away", () => {
		expect(handsOffAt(5 * MINUTE, 0)).toBeUndefined();
	});

	it("comes before pi's next refresh would, so it only follows the last one", () => {
		const { due } = idleHandoffTimes(0, 5 * MINUTE);
		expect(due).toBeGreaterThan(0.9 * 5 * MINUTE);
		expect(due).toBeLessThan(5 * MINUTE);
	});

	it("leaves a session that is small, that you are typing in, or whose cache is gone as it is", () => {
		const now = AWAY_MS + MINUTE;
		const expiry = now + 10_000;
		expect(idleHandoffDue({ ...state, now, expiry })).toBe(true);
		expect(idleHandoffDue({ ...state, now, expiry, tokens: 90_000 })).toBe(false);
		expect(idleHandoffDue({ ...state, now, expiry, typing: true })).toBe(false);
		expect(idleHandoffDue({ ...state, now: expiry, expiry })).toBe(false);
		// The threshold, lowered for a small window, caps the idle handoff's size.
		expect(idleHandoffDue({ ...state, now, expiry, tokens: 90_000, threshold: 80_000 })).toBe(true);
	});
});

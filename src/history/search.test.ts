import { appendFileSync, existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handoffFile } from "../handoffs/handoff-file.ts";
import type { HistorySettings } from "../settings.ts";
import { HANDOFF_MESSAGE } from "./entries.ts";
import { MAX_MATCHES, messagesReading, resultsText, sessionReading } from "./reading.ts";
import { scanSessions } from "./scan.ts";
import { searchHistory } from "./search.ts";
import { SessionIndex } from "./session-index.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const HOUR = 3_600_000;
const line = (entry: object) => `${JSON.stringify(entry)}\n`;
const time = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

function session(id: string, cwd: string, hours: number, entries: object[], parent?: string): string {
	return (
		line({ type: "session", id, cwd, timestamp: time(hours), ...(parent ? { parentSession: parent } : {}) }) +
		entries.map(line).join("")
	);
}
const you = (id: string, text: string, hours: number) => ({
	type: "message",
	id,
	timestamp: time(hours),
	message: { role: "user", content: text },
});
const ran = (id: string, command: string, output: string, hours: number) => [
	{
		type: "message",
		id: `${id}c`,
		timestamp: time(hours),
		message: { role: "assistant", content: [{ type: "toolCall", id: `${id}t`, name: "bash", arguments: { command } }] },
	},
	{
		type: "message",
		id,
		timestamp: time(hours),
		message: { role: "toolResult", toolCallId: `${id}t`, toolName: "bash", content: [{ type: "text", text: output }] },
	},
];

function setup() {
	const home = mkdtempSync(join(tmpdir(), "castro-history-"));
	const sessionsDir = join(home, ".castro", "agent", "sessions");
	const dir = join(sessionsDir, "--w--");
	mkdirSync(dir, { recursive: true });
	const projectOf = (cwd: string) => join(home, "projects", cwd.split("/").at(-1) ?? "");
	const scan = (history: HistorySettings = { indexMonths: 12 }, openFiles = () => new Set<string>()) =>
		scanSessions({ home, sessionsDir, projectOf, history, openFiles, now: NOW });
	const search = (words: string, options: Partial<Parameters<typeof searchHistory>[2]> = {}) => {
		const index = SessionIndex.open(home);
		try {
			return searchHistory(index, words, { sessions: 10, matches: 3, width: 120, ...options });
		} finally {
			index.close();
		}
	};
	const byId = (id: string) => {
		const index = SessionIndex.open(home);
		try {
			return index.sessionsById(id)[0];
		} finally {
			index.close();
		}
	};
	return { home, dir, scan, search, byId, shop: projectOf("/w/shop") };
}

describe("searching session history", () => {
	it("finds what a session's messages, commands and output said, the latest match first, with snippets", async () => {
		const { dir, scan, search, shop } = setup();
		writeFileSync(
			join(dir, "a.jsonl"),
			session("a", "/w/shop", 30, [
				you("a1", "The deploy fails with connection reset by peer", 30),
				...ran("a2", "npm run deploy", "Error: connection reset by peer", 29),
			]),
		);
		writeFileSync(
			join(dir, "b.jsonl"),
			session("b", "/w/shop", 5, [...ran("b1", "git push", "! [rejected] main -> main, the connection was reset", 5)]),
		);
		writeFileSync(
			join(dir, "c.jsonl"),
			session("c", "/w/blog", 1, [you("c1", "Connection reset again, in the blog", 1)]),
		);
		await scan();
		const results = search("connection reset", { project: shop });
		expect(results?.hits.map((hit) => hit.session.id)).toEqual(["b", "a"]);
		expect(results?.sessions).toBe(2);
		const [, older] = results?.hits ?? [];
		expect(older?.session.count).toBe(2);
		expect(older?.matches.map((match) => [match.entry, match.kind])).toEqual([
			["a2", "output"],
			["a1", "you"],
		]);
		expect(older?.matches[0]?.snippet).toBe("Error: connection reset by peer");
		// A phrase matches its words in a row; every project's sessions with all.
		expect(search('"connection reset by peer"', { project: shop })?.hits.map((hit) => hit.session.id)).toEqual(["a"]);
		expect(search("connection reset")?.hits.map((hit) => hit.session.id)).toEqual(["c", "b", "a"]);
		expect(search("connection reset", { exclude: "c" })?.sessions).toBe(2);
		expect(search('?? "" --')).toBeUndefined();
	});

	it("puts the session carried on from first, and stems the words", async () => {
		const { dir, scan, search, shop } = setup();
		const parent = join(dir, "p.jsonl");
		writeFileSync(parent, session("p", "/w/shop", 50, [you("p1", "The restart drops the model", 50)]));
		writeFileSync(join(dir, "q.jsonl"), session("q", "/w/shop", 2, [you("q1", "Restarting keeps the model now", 2)]));
		await scan();
		expect(search("restarted", { project: shop })?.hits.map((hit) => hit.session.id)).toEqual(["q", "p"]);
		expect(search("restarted", { project: shop, first: parent })?.hits.map((hit) => hit.session.id)).toEqual([
			"p",
			"q",
		]);
		expect(search("resta", { project: shop, prefix: true })?.sessions).toBe(2);
	});

	it("adds what a file gained, and reads one written again afresh", async () => {
		const { dir, scan, search } = setup();
		const file = join(dir, "a.jsonl");
		writeFileSync(file, session("a", "/w/shop", 3, [you("a1", "first words", 3)]));
		await scan();
		appendFileSync(file, line(you("a2", "second words", 2)));
		await scan();
		expect(search("words")?.hits[0]?.session.count).toBe(2);
		writeFileSync(file, session("a", "/w/shop", 1, [you("a3", "other text", 1)]));
		await scan();
		expect(search("words")?.hits).toEqual([]);
		expect(search("other")?.hits[0]?.matches.map((match) => match.entry)).toEqual(["a3"]);
	});

	it("keeps the months it is set to, and indexes a session again once it is back in them", async () => {
		const { dir, scan, search } = setup();
		const file = join(dir, "old.jsonl");
		writeFileSync(file, session("old", "/w/shop", 24 * 400, [you("o1", "an ancient question", 24 * 400)]));
		const old = new Date(NOW - 400 * 24 * HOUR);
		utimesSync(file, old, old);
		await scan();
		expect(search("ancient")?.hits).toEqual([]);
		await scan({ indexMonths: 24 });
		expect(search("ancient")?.hits.map((hit) => hit.session.id)).toEqual(["old"]);
		await scan({ indexMonths: 12 });
		expect(search("ancient")?.hits).toEqual([]);
	});

	it("deletes session files older than you keep them, with their handoffs, but never an open one", async () => {
		const { home, dir, scan, search } = setup();
		const project = join(home, "projects", "shop");
		const old = new Date(NOW - 800 * 24 * HOUR);
		for (const id of ["gone", "open"]) {
			writeFileSync(join(dir, `${id}.jsonl`), session(id, "/w/shop", 24 * 800, [you(`${id}1`, "old words", 24 * 800)]));
			utimesSync(join(dir, `${id}.jsonl`), old, old);
			mkdirSync(join(project, "handoffs"), { recursive: true });
			writeFileSync(handoffFile(project, id), "## What I was doing\n");
		}
		writeFileSync(join(dir, "new.jsonl"), session("new", "/w/shop", 1, [you("n1", "new words", 1)]));
		await scan({ indexMonths: 36 });
		const scanned = await scan(
			{ indexMonths: 36, deleteSessionsAfterMonths: 24 },
			() => new Set([join(dir, "open.jsonl")]),
		);
		expect(scanned.deleted).toBe(1);
		expect(existsSync(join(dir, "gone.jsonl"))).toBe(false);
		expect(existsSync(handoffFile(project, "gone"))).toBe(false);
		expect(existsSync(join(dir, "open.jsonl"))).toBe(true);
		expect(existsSync(handoffFile(project, "open"))).toBe(true);
		expect(search("words")?.hits.map((hit) => hit.session.id)).toEqual(["new", "open"]);
	});
});

describe("what the agent reads of session history", () => {
	it("gives at most ten matches, saying how many more sessions match", async () => {
		const { dir, scan, search } = setup();
		for (let index = 0; index < 12; index++) {
			const entries = [0, 1, 2].map((each) => you(`s${index}m${each}`, `flaky test number ${each}`, index + 1));
			writeFileSync(join(dir, `s${index}.jsonl`), session(`s${index}`, "/w/shop", index + 1, entries));
		}
		await scan();
		const results = search("flaky");
		if (!results) throw new Error("no results");
		const text = resultsText(results, { now: NOW, taskName: () => undefined });
		expect(text.match(/^ {2}- entry /gm)).toHaveLength(MAX_MATCHES);
		expect(text).toContain("; 8 more sessions match, which more words narrow:");
		expect(text).toContain("- Session s0, 1h ago: flaky test number 0 (3 matches)");
		expect(text).toContain("  - entry s0m2 (you, 1h ago): flaky test number 2");
	});

	it("reads a session's line, facts and handoff, or the messages around an entry", async () => {
		const { home, dir, scan, byId } = setup();
		const entries = [
			you("a1", "Make the deploy retry", 3),
			...ran("a2", "npm run deploy", "Error: connection reset by peer", 3),
			{ type: "custom_message", id: "a3", customType: HANDOFF_MESSAGE, content: "## What I was doing\nRetrying" },
			you("a4", "Carry on", 2),
		];
		writeFileSync(join(dir, "a.jsonl"), session("a", "/w/shop", 3, entries));
		await scan();
		const found = byId("a");
		if (!found) throw new Error("not indexed");
		const context = { now: NOW, taskName: () => undefined };
		const plain = await sessionReading(found, context);
		expect(plain).toContain("Session a in /w/shop, started 3h ago, last active 2h ago.");
		expect(plain).toContain("It did not hand off. Its last exchange:\nUser: Carry on");
		expect(plain).toContain("Its entries run from a1 to a4; read the messages around one with entry.");
		mkdirSync(join(home, "projects", "shop", "handoffs"), { recursive: true });
		writeFileSync(
			handoffFile(join(home, "projects", "shop"), "a"),
			"---\nsession: a\n---\n## What I was doing\nDeploys",
		);
		expect(await sessionReading(found, context)).toContain("Its handoff:\n\n## What I was doing\nDeploys");
		const around = await messagesReading(found, "a2", context);
		expect(around).toContain("around entry a2:");
		expect(around).toContain("→ bash: npm run deploy\n← Error: connection reset by peer");
		expect(await messagesReading(found, "nope", context)).toBeUndefined();
	});
});

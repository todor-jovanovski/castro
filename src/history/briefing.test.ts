import { describe, expect, it } from "vitest";
import { estimateTokens, parseState } from "../tasks/task-state.ts";
import type { Task } from "../tasks/tasks.ts";
import { ago, BRIEFING_TOKEN_CAP, renderBriefing } from "./briefing.ts";
import { emptyDigest } from "./session-facts.ts";
import type { IndexedSession } from "./session-index.ts";

const NOW = Date.UTC(2026, 11, 5, 12);
const HOUR = 3_600_000;

function task(name: string, worked: number, branches: string[] = [], plan = ""): Task {
	return {
		name,
		project: "/p",
		id: `id-${name}`,
		status: "open",
		created: 0,
		worked,
		branches,
		ideas: [],
		sessions: [],
		fresh: [],
		state: parseState(`## Goal\nThe goal of ${name}\n## Plan\n${plan}`),
	};
}

function session(id: string, active: number, line: string, tasks: string[] = []): IndexedSession {
	return { file: `/s/${id}.jsonl`, id, project: "/p", active, digest: { ...emptyDigest(), line, tasks } };
}

describe("a briefing", () => {
	it("names the open tasks, this branch's first, the sessions that did something and the open ideas", () => {
		const text = renderBriefing({
			project: "shop",
			tasks: [task("checkout", NOW - 2 * HOUR), task("login", NOW - 30 * 24 * HOUR, ["fix/login"], "- [x] a\n- [ ] b")],
			branch: "fix/login",
			sessions: [
				session("01a1639c-ebb9-765d-80eb-8add417b1888", NOW - HOUR, "Fixed the login form", ["id-login"]),
				session("01a15f00-aaaa-7000-8000-000000000000", NOW - 26 * HOUR, "Looked into the cart"),
			],
			taskNames: new Map([["id-login", "login"]]),
			ideas: 2,
			now: NOW,
		});
		expect(text).toBe(
			[
				"Briefing on the project shop, as this session started:",
				"Open tasks, this branch's first, then by when they were last worked on:",
				"- login 1/2 (branch fix/login, stale, 4w ago): The goal of login",
				"- checkout (2h ago): The goal of checkout",
				"Its latest sessions that did something, by id, which the history tool reads:",
				"- 1h ago, login: Fixed the login form (01a1639c-ebb9)",
				"- yesterday: Looked into the cart (01a15f00-aaaa)",
				"The project has 2 open ideas; the idea tool lists them.",
			].join("\n"),
		);
	});

	it("is nothing for a project with nothing to tell of", () => {
		expect(renderBriefing({ project: "shop", tasks: [], sessions: [], taskNames: new Map(), ideas: 0, now: NOW })).toBe(
			"",
		);
	});

	it("stays under its cap, however much there is, dropping the oldest sessions first", () => {
		const long = "A line as long as a line may be, which the agent kept current as it worked on the task".repeat(2);
		const text = renderBriefing({
			project: "shop",
			tasks: Array.from({ length: 20 }, (_, i) => task(`task-${i}`, NOW - i * HOUR, [`branch/${i}`])),
			sessions: Array.from({ length: 20 }, (_, i) =>
				session(`0000000${i}-0000-7000-8000-000000000000`, NOW - i * HOUR, long),
			),
			taskNames: new Map(),
			ideas: 3,
			now: NOW,
		});
		expect(estimateTokens(text)).toBeLessThanOrEqual(BRIEFING_TOKEN_CAP);
		expect(text.split("\n").length).toBeLessThanOrEqual(20);
		expect(text).toContain("- task-0 ");
		expect(text).toContain("The project has 3 open ideas");
	});

	it("says how long ago in a word or two", () => {
		expect(ago(NOW - 20_000, NOW)).toBe("just now");
		expect(ago(NOW - 5 * 60_000, NOW)).toBe("5m ago");
		expect(ago(NOW - 3 * HOUR, NOW)).toBe("3h ago");
		expect(ago(NOW - 30 * HOUR, NOW)).toBe("yesterday");
		expect(ago(NOW - 4 * 24 * HOUR, NOW)).toBe("4d ago");
		expect(ago(NOW - 21 * 24 * HOUR, NOW)).toBe("3w ago");
	});
});

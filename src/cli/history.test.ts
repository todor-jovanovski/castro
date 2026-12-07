import { describe, expect, it } from "vitest";
import { historyQuery } from "../history/query.ts";
import { emptyDigest } from "../history/session-facts.ts";
import { resultLines } from "./history.ts";

describe("castro history", () => {
	it("prints each session's when, project, id and line, its snippets, and the command that resumes it", () => {
		const query = historyQuery("connection reset");
		if (!query) throw new Error("no query");
		const now = Date.UTC(2026, 11, 6, 12);
		const lines = resultLines(
			{
				query,
				sessions: 3,
				hits: [
					{
						session: {
							num: 1,
							file: "/Users/me/.castro/agent/sessions/--w-shop--/a b.jsonl",
							id: "01a1639c-ebb9-7000-8000-000000000000",
							project: "/Users/me/.castro/projects/shop-3f9a1c2e",
							active: now - 3_600_000,
							latest: now - 3_600_000,
							count: 2,
							digest: { ...emptyDigest(), line: "Fixed the deploy" },
						},
						matches: [
							{ entry: "a2", offset: 0, length: 1, time: now, snippet: "Error: connection reset", kind: "output" },
						],
					},
				],
			},
			true,
			now,
		);
		expect(lines).toEqual([
			"1h ago · shop · 01a1639c-ebb9 · 2 matches",
			"  Fixed the deploy",
			"  output  Error: connection reset",
			"  castro --session '/Users/me/.castro/agent/sessions/--w-shop--/a b.jsonl'",
			"",
			"2 more sessions match; more words narrow the search.",
		]);
	});
});

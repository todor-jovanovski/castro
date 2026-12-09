import { describe, expect, test } from "vitest";
import { revertedLine } from "./review.ts";

describe("the line naming what you reverted in review", () => {
	test("names whole turns undone, then the changes and files reverted in each review", () => {
		expect(
			revertedLine(
				['the turn "Add the login form"', 'the turn "Fix it", except src/a.ts, which changed since'],
				[
					{ label: 'the turn "Style it"', files: { "src/auth/login.ts": 2, "src/b.ts": "file" } },
					{ label: "this session", files: { "README.md": 1 } },
				],
			),
		).toBe(
			'Reverted in review: the turn "Add the login form"; the turn "Fix it", except src/a.ts, which changed since; src/auth/login.ts, 2 hunks; src/b.ts, the whole file (reviewing the turn "Style it"); README.md, 1 hunk (reviewing this session)',
		);
	});

	test("is none when nothing was reverted", () => {
		expect(revertedLine([], [])).toBeUndefined();
		expect(revertedLine([], [{ label: "this session", files: {} }])).toBeUndefined();
	});
});

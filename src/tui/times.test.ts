import { describe, expect, it } from "vitest";
import { ago, resetText } from "./times.ts";

describe("resetText", () => {
	const now = new Date(2026, 11, 4, 8, 0).getTime();

	it("says how soon within a day, and the day and time beyond", () => {
		expect(resetText(now + 30_000, now)).toBe("now");
		expect(resetText(now + 42 * 60_000, now)).toBe("42m");
		expect(resetText(now + (3 * 60 + 48) * 60_000, now)).toBe("3h 48m");
		expect(resetText(now + 2 * 3_600_000, now)).toBe("2h");
		expect(resetText(new Date(2026, 11, 7, 17, 59).getTime(), now)).toBe("Mon 17:59");
		expect(resetText(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe("Dec 20 09:05");
	});
});

describe("ago", () => {
	it("is brief", () => {
		expect([5_000, 4 * 60_000, 2 * 3_600_000, 3 * 86_400_000].map((elapsed) => ago(0, elapsed))).toEqual([
			"5s",
			"4m",
			"2h",
			"3d",
		]);
	});
});

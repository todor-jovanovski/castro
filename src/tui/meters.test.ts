import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { ago, bar, resetText, tokens } from "./meters.ts";
import { Paint, palette } from "./palette.ts";

const paint = new Paint(palette("dark"), "truecolor");
const plain = (text: string) => stripTerminalSequences(text);

describe("bar", () => {
	it("fills in half cells and keeps its width", () => {
		expect(plain(bar(paint, 0.25, 10))).toBe("━━╸━━━━━━━");
		expect(plain(bar(paint, 1.5, 4))).toBe("━━━━");
		expect(visibleWidth(bar(paint, 0.33, 12, { pace: 0.8 }))).toBe(12);
		expect(bar(paint, 0.5, 0)).toBe("");
	});

	it("draws the time gone lighter behind the bar", () => {
		const behind = paint.fg(paint.colors.highlightHigh, "━━━");
		expect(bar(paint, 0.2, 10, { pace: 0.5 })).toContain(behind);
		expect(bar(paint, 0.6, 10, { pace: 0.5 })).not.toContain(paint.fg(paint.colors.highlightHigh, "━"));
	});
});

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

describe("tokens and ago", () => {
	it("are brief", () => {
		expect([950, 1200, 34_000, 1_200_000, 12_000_000].map(tokens)).toEqual(["950", "1.2k", "34k", "1.2M", "12M"]);
		expect([5_000, 4 * 60_000, 2 * 3_600_000, 3 * 86_400_000].map((elapsed) => ago(0, elapsed))).toEqual([
			"5s",
			"4m",
			"2h",
			"3d",
		]);
	});
});

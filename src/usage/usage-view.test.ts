import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { resetText } from "../tui/meters.ts";
import { Paint, palette } from "../tui/palette.ts";
import { SESSION_WINDOW_MS, WEEKLY_WINDOW_MS } from "./limit-windows.ts";
import { type UsageEntry, UsageView, usageLines } from "./usage-view.ts";

const HOUR = 3_600_000;
const NOW = 100 * HOUR;

const entries: UsageEntry[] = [
	{
		provider: "anthropic-2",
		name: "work-claude",
		service: "Anthropic",
		current: true,
		refreshing: false,
		limits: {
			provider: "anthropic-2",
			updated: NOW - 2 * 60_000,
			source: "usage endpoint",
			windows: [
				{ kind: "session", label: "5h", used: 64, resetsAt: NOW + 2 * HOUR, length: SESSION_WINDOW_MS },
				{ kind: "weekly", label: "week", used: 57, resetsAt: NOW + 30 * HOUR, length: WEEKLY_WINDOW_MS },
				{ kind: "weekly-scoped", label: "Fable", used: 11, resetsAt: NOW + 30 * HOUR, length: WEEKLY_WINDOW_MS },
			],
		},
	},
	{
		provider: "github-copilot",
		name: "GitHub Copilot",
		current: false,
		refreshing: true,
		limits: {
			provider: "github-copilot",
			updated: NOW - HOUR,
			source: "usage endpoint",
			plan: "individual",
			windows: [{ kind: "monthly", label: "premium", used: 92, resetsAt: NOW + 48 * HOUR }],
		},
	},
	{
		provider: "xai",
		name: "xAI",
		current: false,
		refreshing: false,
		note: { text: "Castro cannot ask xAI for its usage; its responses tell none yet.", error: false },
	},
];

function view(shown: UsageEntry[] = entries) {
	const refreshes: boolean[] = [];
	let closed = false;
	const usage = new UsageView({
		source: {
			entries: () => shown,
			refresh: (force) => refreshes.push(force),
			watch: () => () => {},
		},
		paint: () => new Paint(palette("dark"), "truecolor"),
		requestRender: () => {},
		close: () => {
			closed = true;
		},
		height: () => 30,
		now: () => NOW + 2000,
	});
	return {
		usage,
		refreshes,
		closed: () => closed,
		screen: () => usage.render(100).map((line) => stripTerminalSequences(line).trimEnd()),
	};
}

describe("UsageView", () => {
	it("shows every subscription's windows by its account, with its plan, how old they are and why some have none", () => {
		const { screen, usage } = view();
		const lines = screen();
		usage.dispose();
		expect(lines[0]).toMatch(/◆ castro usage +3 subscriptions/);
		expect(lines).toContainEqual(expect.stringMatching(/^ work-claude · Anthropic +this session · 2m ago$/));
		expect(lines).toContainEqual(expect.stringMatching(/^ {3}5h {6}━+ +0% 1h 59m$/));
		expect(lines).toContainEqual(expect.stringMatching(/^ {3}Fable {3}━/));
		expect(lines).toContainEqual(expect.stringMatching(/^ GitHub Copilot · individual +. asking$/));
		expect(lines).toContainEqual(expect.stringMatching(/^ {3}premium ━/));
		expect(lines).toContain("   Castro cannot ask xAI for its usage; its responses tell none yet.");
		expect(lines.at(-1)).toBe(" r ask again · q close");
	});

	it("asks the providers as it opens, all of them again on r, and closes on q", () => {
		const { usage, refreshes, closed } = view();
		expect(refreshes).toEqual([false]);
		usage.handleInput("r");
		expect(refreshes).toEqual([false, true]);
		usage.handleInput("q");
		expect(closed()).toBe(true);
		usage.dispose();
	});

	it("says how to log in when there is no subscription, and as text where no screen can show it", () => {
		const { screen, usage } = view([]);
		expect(screen()).toContain("   You are logged in to no subscription.");
		usage.dispose();
		expect(usageLines([], NOW)).toEqual(["You are logged in to no subscription; /login adds one."]);
		const week = resetText(NOW + 30 * HOUR, NOW);
		expect(usageLines(entries, NOW)).toEqual([
			`work-claude (Anthropic): 5h 64% (resets 2h), week 57% (resets ${week}), Fable 11% (resets ${week})`,
			`GitHub Copilot (individual): premium 92% (resets ${resetText(NOW + 48 * HOUR, NOW)})`,
			"xAI: Castro cannot ask xAI for its usage; its responses tell none yet.",
		]);
	});
});

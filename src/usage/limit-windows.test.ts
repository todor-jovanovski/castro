import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	elapsedShare,
	type LimitWindow,
	mainWindows,
	mergeWindows,
	providerOfHeaders,
	readProviderLimits,
	SESSION_WINDOW_MS,
	tightestWindow,
	WEEKLY_WINDOW_MS,
	windowAt,
	windowsFromCodexUsage,
	windowsFromCopilotUser,
	windowsFromHeaders,
	windowsFromKimiUsages,
	windowsFromUsageEndpoint,
	writeProviderLimits,
} from "./limit-windows.ts";

const HOUR = 3_600_000;

describe("providerOfHeaders", () => {
	it("names the provider whose limit windows a response's headers carry", () => {
		expect(providerOfHeaders({ "Anthropic-Ratelimit-Unified-5h-Utilization": "0.2" })).toBe("anthropic");
		expect(providerOfHeaders({ "x-codex-primary-used-percent": "12" })).toBe("openai-codex");
		expect(providerOfHeaders({ "content-type": "text/event-stream" })).toBeUndefined();
	});
});

describe("windowsFromHeaders", () => {
	it("reads Anthropic's unified headers, shares from 0 to 1 with resets in seconds", () => {
		const windows = windowsFromHeaders(
			{
				"Anthropic-Ratelimit-Unified-5h-Utilization": "0.264",
				"anthropic-ratelimit-unified-5h-reset": "1796380000",
				"anthropic-ratelimit-unified-7d-utilization": "0.397",
				"anthropic-ratelimit-unified-7d-reset": "1796600000",
				"anthropic-ratelimit-unified-7d_opus-utilization": "0.1",
				"anthropic-ratelimit-unified-status": "allowed",
				"anthropic-ratelimit-unified-fallback-percentage": "0.2",
			},
			0,
		);
		expect(windows).toEqual([
			{ kind: "session", label: "5h", used: 26.400000000000002, resetsAt: 1796380000000, length: SESSION_WINDOW_MS },
			{ kind: "weekly", label: "week", used: 39.7, resetsAt: 1796600000000, length: WEEKLY_WINDOW_MS },
			{ kind: "weekly-scoped", label: "Opus", used: 10, resetsAt: undefined, length: WEEKLY_WINDOW_MS },
		]);
	});

	it("reads Codex's primary and secondary windows, by their length", () => {
		const windows = windowsFromHeaders(
			{
				"x-codex-primary-used-percent": "12.5",
				"x-codex-primary-window-minutes": "300",
				"x-codex-primary-reset-after-seconds": "600",
				"x-codex-secondary-used-percent": "40",
				"x-codex-secondary-window-minutes": "10080",
				"x-codex-secondary-reset-at": "1796600000",
			},
			1000,
		);
		expect(windows).toEqual([
			{ kind: "session", label: "5h", used: 12.5, resetsAt: 601_000, length: SESSION_WINDOW_MS },
			{ kind: "weekly", label: "week", used: 40, resetsAt: 1796600000000, length: WEEKLY_WINDOW_MS },
		]);
	});

	it("finds nothing in an API key's headers", () => {
		expect(windowsFromHeaders({ "anthropic-ratelimit-requests-remaining": "999" }, 0)).toEqual([]);
	});
});

describe("windowsFromUsageEndpoint", () => {
	it("takes its list of limits, in percent, with scoped weekly limits by their model", () => {
		const windows = windowsFromUsageEndpoint({
			five_hour: { utilization: 27, resets_at: "2026-12-04T10:59:59.81+00:00" },
			limits: [
				{ kind: "session", percent: 27, percent_precise: 26.4, resets_at: "2026-12-04T10:59:59.81+00:00" },
				{ kind: "weekly_all", percent: 40, percent_precise: 39.7, resets_at: "2026-12-07T16:59:59.81+00:00" },
				{
					kind: "weekly_scoped",
					percent: 2,
					resets_at: "2026-12-07T16:59:59.81+00:00",
					scope: { model: { display_name: "Fable" } },
				},
				{ kind: "something_new", percent: 5 },
			],
		});
		expect(windows.map((window) => [window.kind, window.label, window.used])).toEqual([
			["session", "5h", 26.4],
			["weekly", "week", 39.7],
			["weekly-scoped", "Fable", 2],
		]);
		expect(windows[0]?.resetsAt).toBe(Date.parse("2026-12-04T10:59:59.81Z"));
	});

	it("falls back to its five_hour and seven_day windows", () => {
		const windows = windowsFromUsageEndpoint({
			five_hour: { utilization: 6, resets_at: "2026-12-04T10:59:59Z" },
			seven_day: { utilization: 35, resets_at: null },
			seven_day_opus: null,
		});
		expect(windows).toEqual([
			{
				kind: "session",
				label: "5h",
				used: 6,
				resetsAt: Date.parse("2026-12-04T10:59:59Z"),
				length: SESSION_WINDOW_MS,
			},
			{ kind: "weekly", label: "week", used: 35, resetsAt: undefined, length: WEEKLY_WINDOW_MS },
		]);
	});
});

describe("limit windows over time", () => {
	const session: LimitWindow = {
		kind: "session",
		label: "5h",
		used: 60,
		resetsAt: 5 * HOUR,
		length: SESSION_WINDOW_MS,
	};
	const weekly: LimitWindow = {
		kind: "weekly",
		label: "week",
		used: 30,
		resetsAt: 7 * 24 * HOUR,
		length: WEEKLY_WINDOW_MS,
	};

	it("says how far into a window a time is", () => {
		expect(elapsedShare(session, 2.5 * HOUR)).toBe(0.5);
		expect(elapsedShare({ ...session, length: undefined }, 0)).toBeUndefined();
	});

	it("empties a window once its reset passed, and moves a weekly one's reset on by a week", () => {
		expect(windowAt(session, 6 * HOUR)).toMatchObject({ used: 0, resetsAt: undefined });
		expect(windowAt(weekly, 8 * 24 * HOUR)).toMatchObject({ used: 0, resetsAt: 14 * 24 * HOUR });
		expect(windowAt(weekly, HOUR)).toBe(weekly);
	});

	it("keeps the windows a response does not carry, and finds the tightest", () => {
		const scoped: LimitWindow = { kind: "weekly-scoped", label: "Fable", used: 2 };
		const merged = mergeWindows([session, weekly, scoped], [{ ...weekly, used: 31 }]);
		expect(merged.map((window) => [window.label, window.used])).toEqual([
			["5h", 60],
			["week", 31],
			["Fable", 2],
		]);
		expect(tightestWindow(merged)?.label).toBe("5h");
	});

	it("are shared through a file per provider", () => {
		const home = mkdtempSync("/tmp/castro-u-");
		try {
			writeProviderLimits({ provider: "openai-codex", windows: [session], updated: 5, source: "response" }, home);
			expect(readProviderLimits("openai-codex", home)).toEqual({
				provider: "openai-codex",
				windows: [session],
				updated: 5,
				source: "response",
			});
			expect(readProviderLimits("anthropic", join(home, "none"))).toBeUndefined();
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe("windowsFromCodexUsage", () => {
	it("tells the plan's windows apart by their length, and reads single models' limits as scoped", () => {
		const usage = windowsFromCodexUsage(
			{
				plan_type: "pro",
				rate_limit: {
					allowed: true,
					limit_reached: false,
					primary_window: { used_percent: 61, limit_window_seconds: 604800, reset_at: 1796600000 },
					secondary_window: null,
				},
				additional_rate_limits: [
					{
						limit_name: "GPT-5.3-Codex-Spark",
						metered_feature: "codex_bengalfox",
						rate_limit: {
							primary_window: { used_percent: 3, limit_window_seconds: 18000, reset_after_seconds: 60 },
							secondary_window: { used_percent: 9, limit_window_seconds: 604800, reset_at: 1796600000 },
						},
					},
				],
			},
			1000,
		);
		expect(usage).toEqual({
			plan: "pro",
			limited: false,
			windows: [
				{ kind: "weekly", label: "week", length: WEEKLY_WINDOW_MS, used: 61, resetsAt: 1796600000000 },
				{
					kind: "weekly-scoped",
					label: "GPT-5.3-Codex-Spark",
					length: WEEKLY_WINDOW_MS,
					used: 9,
					resetsAt: 1796600000000,
				},
				{ kind: "other", label: "GPT-5.3-Codex-Spark 5h", length: SESSION_WINDOW_MS, used: 3, resetsAt: 61_000 },
			],
		});
		expect(windowsFromCodexUsage({ rate_limit: { limit_reached: true } }, 0)).toEqual({
			plan: undefined,
			limited: true,
			windows: [],
		});
	});
});

describe("windowsFromCopilotUser", () => {
	it("reads the monthly quotas with a limit, premium requests first, until the reset date", () => {
		const usage = windowsFromCopilotUser({
			copilot_plan: "individual",
			quota_reset_date: "2027-01-01",
			quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
			quota_snapshots: {
				chat: { unlimited: true, entitlement: 0, percent_remaining: 100 },
				completions: { unlimited: false, entitlement: 2000, percent_remaining: 90 },
				premium_interactions: { unlimited: false, entitlement: 300, percent_remaining: 8.4 },
			},
		});
		const reset = Date.parse("2027-01-01T00:00:00.000Z");
		expect(usage.plan).toBe("individual");
		expect(usage.windows).toEqual([
			{ kind: "monthly", label: "premium", used: 91.6, resetsAt: reset, length: 31 * 24 * HOUR },
			{ kind: "monthly", label: "completions", used: 10, resetsAt: reset, length: 31 * 24 * HOUR },
		]);
		expect(mainWindows(usage.windows).map((window) => window.label)).toEqual(["premium", "completions"]);
	});
});

describe("windowsFromKimiUsages", () => {
	it("reads the weekly quota and the shorter windows, whose numbers Kimi gives as strings", () => {
		const usage = windowsFromKimiUsages({
			usage: { limit: "100", used: "25", remaining: "75", resetTime: "2026-12-10T00:00:00Z" },
			limits: [
				{
					window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
					detail: { limit: "20", remaining: "15", resetTime: "2026-12-04T15:00:00Z" },
				},
			],
		});
		expect(usage.windows).toEqual([
			{
				kind: "session",
				label: "5h",
				length: SESSION_WINDOW_MS,
				used: 25,
				resetsAt: Date.parse("2026-12-04T15:00:00Z"),
			},
			{
				kind: "weekly",
				label: "week",
				length: WEEKLY_WINDOW_MS,
				used: 25,
				resetsAt: Date.parse("2026-12-10T00:00:00Z"),
			},
		]);
	});
});

describe("mainWindows", () => {
	it("are the 5-hour and weekly windows, without the scoped ones", () => {
		const windows: LimitWindow[] = [
			{ kind: "session", label: "5h", used: 1 },
			{ kind: "weekly", label: "week", used: 2 },
			{ kind: "weekly-scoped", label: "Fable", used: 3 },
		];
		expect(mainWindows(windows).map((window) => window.label)).toEqual(["5h", "week"]);
	});
});

import { isRetryableAssistantError } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { type FailedAnswer, limitedFromHeaders, limitHit, limitText, resetsWhen } from "./limit-hits.ts";
import { isLimited } from "./limit-windows.ts";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function failed(answer: Partial<FailedAnswer>): FailedAnswer {
	return { errorMessage: "", model: "claude-opus-4-5", now: NOW, ...answer };
}

/** Anthropic's unified headers of a refused request, as a subscription login gets them. */
function rejected(claim: string, extra: Record<string, string> = {}): Record<string, string> {
	return {
		"Anthropic-Ratelimit-Unified-Status": "rejected",
		"anthropic-ratelimit-unified-representative-claim": claim,
		"anthropic-ratelimit-unified-reset": String((NOW + 2 * HOUR) / 1000),
		"anthropic-ratelimit-unified-5h-utilization": "1.0",
		"retry-after": "7200",
		...extra,
	};
}

const ANTHROPIC_429 =
	'429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."}}';

describe("limitHit", () => {
	it("reads a refused request's window and reset from Anthropic's unified headers", () => {
		expect(limitHit(failed({ status: 429, headers: rejected("five_hour"), errorMessage: ANTHROPIC_429 }))).toEqual({
			kind: "limit",
			what: "5-hour limit",
			resetsAt: NOW + 2 * HOUR,
		});
		expect(limitHit(failed({ status: 429, headers: rejected("seven_day") }))?.what).toBe("weekly limit");
		expect(limitHit(failed({ status: 429, headers: rejected("overage") }))?.what).toBe("extra usage limit");
		expect(limitHit(failed({ status: 429, headers: rejected("something_new") }))?.what).toBe("usage limit");
	});

	it("tells a weekly limit of one family of models, which binds only the model asked for", () => {
		expect(limitHit(failed({ status: 429, headers: rejected("seven_day_opus") }))).toEqual({
			kind: "limit",
			what: "weekly limit for claude-opus-4-5",
			resetsAt: NOW + 2 * HOUR,
			model: "claude-opus-4-5",
		});
	});

	it("takes the reset of the claim's window where the unified reset is missing", () => {
		const headers = rejected("seven_day", { "anthropic-ratelimit-unified-7d-reset": String((NOW + 50 * HOUR) / 1000) });
		delete headers["anthropic-ratelimit-unified-reset"];
		expect(limitHit(failed({ status: 429, headers }))?.resetsAt).toBe(NOW + 50 * HOUR);
	});

	it("leaves a request rate pi waits out to pi, as an API key's per-minute limit", () => {
		const headers = { "anthropic-ratelimit-requests-remaining": "0", "retry-after": "20" };
		expect(limitHit(failed({ status: 429, headers, errorMessage: ANTHROPIC_429 }))).toBeUndefined();
		const allowed = { ...rejected("five_hour"), "Anthropic-Ratelimit-Unified-Status": "allowed_warning" };
		expect(limitHit(failed({ status: 429, headers: allowed, errorMessage: ANTHROPIC_429 }))).toBeUndefined();
		expect(limitHit(failed({ errorMessage: "529 overloaded_error: Overloaded" }))).toBeUndefined();
		expect(limitHit(failed({ errorMessage: "fetch failed: ECONNRESET" }))).toBeUndefined();
	});

	it("reads the window Codex used up from its headers on a refused request", () => {
		const headers = {
			"x-codex-primary-used-percent": "100",
			"x-codex-primary-window-minutes": "300",
			"x-codex-primary-reset-after-seconds": "3600",
			"x-codex-secondary-used-percent": "64",
			"x-codex-secondary-window-minutes": "10080",
		};
		expect(limitHit(failed({ status: 429, headers }))).toEqual({
			kind: "limit",
			what: "5-hour limit",
			resetsAt: NOW + HOUR,
		});
		expect(limitHit(failed({ status: 200, headers }))).toBeUndefined();
	});

	it("reads ChatGPT's usage limit from pi's words for it, and its reset", () => {
		const said = "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.";
		expect(limitHit(failed({ errorMessage: said }))).toEqual({
			kind: "limit",
			what: "usage limit",
			resetsAt: NOW + 42 * MINUTE,
		});
		const raw = '{"error":{"type":"usage_limit_reached","resets_at":1796700000,"plan_type":"plus"}}';
		expect(limitHit(failed({ errorMessage: raw }))?.resetsAt).toBe(1796700000 * 1000);
		const after = '{"error":{"type":"usage_limit_reached","resets_in_seconds":600}}';
		expect(limitHit(failed({ errorMessage: after }))?.resetsAt).toBe(NOW + 10 * MINUTE);
	});

	it("tells a spent quota and spent credit apart", () => {
		expect(limitHit(failed({ errorMessage: '402 {"error":{"code":"quota_exceeded"}}' }))?.what).toBe("usage limit");
		expect(limitHit(failed({ errorMessage: "Monthly usage limit reached" }))?.kind).toBe("limit");
		expect(limitHit(failed({ errorMessage: '429 {"code":"1308","msg":"Usage limit"}' }))?.kind).toBe("limit");
		const credit = "400 Your credit balance is too low to access the Anthropic API.";
		expect(limitHit(failed({ errorMessage: credit }))).toEqual({ kind: "credit", what: "credit" });
		const quota =
			"429 You exceeded your current quota, please check your plan and billing details. (insufficient_quota)";
		expect(limitHit(failed({ errorMessage: quota }))?.kind).toBe("credit");
	});

	it("counts a wait the provider asks for past what pi waits as a limit until then", () => {
		const said = `Server requested 5400s retry delay (max: 60s). ${ANTHROPIC_429}`;
		expect(limitHit(failed({ errorMessage: said }))).toEqual({
			kind: "limit",
			what: "request limit",
			resetsAt: NOW + 90 * MINUTE,
		});
	});
});

describe("limitedFromHeaders", () => {
	it("says whether the account has reached a limit, and until when, where the headers tell", () => {
		expect(limitedFromHeaders(rejected("five_hour"), 429, NOW)).toEqual({ limited: true, until: NOW + 2 * HOUR });
		expect(limitedFromHeaders(rejected("seven_day_opus"), 429, NOW)).toEqual({ limited: false });
		expect(limitedFromHeaders({ "anthropic-ratelimit-unified-status": "allowed" }, 200, NOW)).toEqual({
			limited: false,
		});
		expect(limitedFromHeaders({ "x-codex-primary-used-percent": "12" }, 200, NOW)).toEqual({ limited: false });
		expect(limitedFromHeaders({ "content-type": "text/event-stream" }, 200, NOW)).toBeUndefined();
	});

	it("lets a limit lapse at its reset", () => {
		const limits = { provider: "anthropic", windows: [], updated: NOW, source: "response" as const };
		expect(isLimited({ ...limits, limited: true, limitedUntil: NOW + HOUR }, NOW)).toBe(true);
		expect(isLimited({ ...limits, limited: true, limitedUntil: NOW - 1 }, NOW)).toBe(false);
		expect(isLimited({ ...limits, limited: true }, NOW)).toBe(true);
		expect(isLimited(limits, NOW)).toBe(false);
	});
});

describe("limitText", () => {
	const clock = (time: number) => {
		const date = new Date(time);
		return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	};

	it("says what ran out and when it resets", () => {
		const resetsAt = NOW + 2 * HOUR + 13 * MINUTE;
		expect(limitText("work-claude", { kind: "limit", what: "5-hour limit", resetsAt }, NOW)).toBe(
			`work-claude hit its 5-hour limit, which resets at ${clock(resetsAt)}, in 2h 13m`,
		);
		expect(limitText("work-openai", { kind: "credit", what: "credit" }, NOW)).toBe("work-openai ran out of credit");
		expect(
			limitText(
				"work-claude",
				{ kind: "limit", what: "weekly limit for claude-opus-4-5", model: "claude-opus-4-5" },
				NOW,
			),
		).toBe("work-claude hit its weekly limit for claude-opus-4-5; its other models go on");
		expect(resetsWhen(NOW + 30_000, NOW)).toBe("within a minute");
		expect(resetsWhen(NOW + 3 * 24 * HOUR, NOW)).toMatch(/^on \w{3} \d\d:\d\d$/);
	});

	it("is in words pi does not retry, so a spent account is not asked again and again", () => {
		const hits = [
			limitHit(failed({ status: 429, headers: rejected("five_hour"), errorMessage: ANTHROPIC_429 })),
			limitHit(failed({ status: 429, headers: rejected("seven_day_opus"), errorMessage: ANTHROPIC_429 })),
			limitHit(failed({ errorMessage: `Server requested 5400s retry delay (max: 60s). ${ANTHROPIC_429}` })),
			limitHit(failed({ errorMessage: "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min." })),
			limitHit(failed({ errorMessage: "429 insufficient_quota" })),
		];
		for (const hit of hits) {
			if (!hit) throw new Error("expected a limit hit");
			const errorMessage = limitText("work-claude", hit, NOW);
			expect(isRetryableAssistantError({ stopReason: "error", errorMessage } as never), errorMessage).toBe(false);
		}
		// What pi would have retried, the provider's own words.
		expect(isRetryableAssistantError({ stopReason: "error", errorMessage: ANTHROPIC_429 } as never)).toBe(true);
	});
});

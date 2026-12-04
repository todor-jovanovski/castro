import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { readProviderLimits, writeProviderLimits } from "./limit-windows.ts";
import { askUsageEndpoint, chatgptAccountId, STALE_MS, type UsageLogin } from "./usage-endpoints.ts";

const homes: string[] = [];
afterEach(() => {
	for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
	const dir = mkdtempSync("/tmp/castro-u-");
	homes.push(dir);
	return dir;
}

const anthropicAnswer = {
	limits: [
		{ kind: "session", percent_precise: 26.4, resets_at: "2026-12-04T10:59:59Z" },
		{ kind: "weekly_all", percent_precise: 39.7, resets_at: "2026-12-07T16:59:59Z" },
	],
};

function endpoint(status: number, body: unknown = anthropicAnswer) {
	const asked: { url: string; headers: Record<string, string>; redirect?: string }[] = [];
	const fetcher = (async (url: string, init: { headers: Record<string, string>; redirect?: string }) => {
		asked.push({ url, headers: init.headers, redirect: init.redirect });
		return new Response(JSON.stringify(body), { status });
	}) as unknown as typeof fetch;
	return { asked, fetcher };
}

function login(token = "access-token", stored: Record<string, unknown> = {}, baseUrl?: string): UsageLogin {
	return { token: async () => token, stored: () => stored, baseUrl };
}

/** A JSON Web Token with a payload, as ChatGPT's access tokens carry the account they were issued for. */
function jwt(payload: object): string {
	return `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
}

describe("askUsageEndpoint", () => {
	it("asks Anthropic with the login's token and shares the windows it answers", async () => {
		const dir = home();
		const { asked, fetcher } = endpoint(200);
		const outcome = await askUsageEndpoint({
			home: dir,
			provider: "anthropic",
			login: login(),
			userAgent: "castro/0.2.0",
			fetch: fetcher,
			now: () => 1000,
		});
		expect(outcome).toEqual({ learned: true });
		expect(asked[0]?.url).toBe("https://api.anthropic.com/api/oauth/usage");
		expect(asked[0]?.redirect).toBe("error");
		expect(asked[0]?.headers).toMatchObject({
			authorization: "Bearer access-token",
			"anthropic-beta": "oauth-2025-04-20",
			"user-agent": "castro/0.2.0",
		});
		expect(readProviderLimits("anthropic", dir)).toMatchObject({
			updated: 1000,
			checked: 1000,
			source: "usage endpoint",
			windows: [
				{ label: "5h", used: 26.4 },
				{ label: "week", used: 39.7 },
			],
		});
	});

	it("asks ChatGPT for a Codex login, for the account its token was issued for", async () => {
		const dir = home();
		const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "account-1" } });
		const { asked, fetcher } = endpoint(200, {
			plan_type: "plus",
			rate_limit: {
				primary_window: { used_percent: 12, limit_window_seconds: 18000, reset_at: 1796390000 },
				secondary_window: { used_percent: 40, limit_window_seconds: 604800, reset_after_seconds: 3600 },
			},
		});
		const outcome = await askUsageEndpoint({
			home: dir,
			provider: "openai-codex",
			login: login(token),
			userAgent: "castro",
			fetch: fetcher,
			now: () => 1000,
		});
		expect(outcome).toEqual({ learned: true });
		expect(asked[0]?.url).toBe("https://chatgpt.com/backend-api/wham/usage");
		expect(asked[0]?.headers).toMatchObject({ authorization: `Bearer ${token}`, "chatgpt-account-id": "account-1" });
		expect(readProviderLimits("openai-codex", dir)).toMatchObject({
			plan: "plus",
			windows: [
				{ kind: "session", used: 12, resetsAt: 1796390000000 },
				{ kind: "weekly", used: 40, resetsAt: 1000 + 3600_000 },
			],
		});
	});

	it("asks GitHub for a Copilot login with its GitHub token, on GitHub Enterprise where it logged in", async () => {
		const dir = home();
		const { asked, fetcher } = endpoint(200, {
			copilot_plan: "individual",
			quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
			quota_snapshots: { premium_interactions: { entitlement: 300, percent_remaining: 25, unlimited: false } },
		});
		const copilot = login("copilot-token", { refresh: "ghu_github", enterpriseUrl: "https://acme.ghe.com" });
		const outcome = await askUsageEndpoint({
			home: dir,
			provider: "github-copilot",
			login: copilot,
			userAgent: "castro",
			fetch: fetcher,
		});
		expect(outcome).toEqual({ learned: true });
		expect(asked[0]?.url).toBe("https://api.acme.ghe.com/copilot_internal/user");
		expect(asked[0]?.headers).toMatchObject({ authorization: "token ghu_github" });
		expect(readProviderLimits("github-copilot", dir)?.windows).toMatchObject([{ label: "premium", used: 75 }]);
	});

	it("sends Kimi's API key only to Kimi's own service", async () => {
		const dir = home();
		const { asked, fetcher } = endpoint(200, {});
		const ask = (baseUrl: string) =>
			askUsageEndpoint({
				home: dir,
				provider: "kimi-coding",
				login: login("sk-kimi", {}, baseUrl),
				userAgent: "castro",
				fetch: fetcher,
				staleMs: 0,
			});
		expect(await ask("https://proxy.example.com/coding")).toEqual({ learned: false, why: "no login" });
		expect(asked).toHaveLength(0);
		await ask("https://api.kimi.com/coding/v1");
		expect(asked[0]?.url).toBe("https://api.kimi.com/coding/v1/usages");
	});

	it("leaves the endpoint alone while the shared numbers are fresh, or another agent asked lately", async () => {
		const dir = home();
		const { asked, fetcher } = endpoint(200);
		const ask = (now: number) =>
			askUsageEndpoint({
				home: dir,
				provider: "anthropic",
				login: login("t"),
				userAgent: "castro",
				fetch: fetcher,
				now: () => now,
			});
		writeProviderLimits({ provider: "anthropic", windows: [], updated: 1000, source: "response" }, dir);
		expect(await ask(1000 + STALE_MS - 1)).toEqual({ learned: false, why: "fresh" });
		writeProviderLimits({ provider: "anthropic", windows: [], updated: 0, source: "response", checked: 5000 }, dir);
		expect(await ask(5000 + 1000)).toEqual({ learned: false, why: "fresh" });
		expect(asked).toHaveLength(0);
		expect(await ask(5000 + STALE_MS)).toEqual({ learned: true });
	});

	it("keeps quiet for a while after the endpoint refused, even when asked to ask now", async () => {
		const dir = home();
		const refused = endpoint(429);
		const ask = (now: number, fetcher: typeof fetch) =>
			askUsageEndpoint({
				home: dir,
				provider: "anthropic",
				login: login("t"),
				userAgent: "castro",
				fetch: fetcher,
				now: () => now,
				staleMs: 0,
			});
		expect(await ask(0, refused.fetcher)).toMatchObject({ learned: false, why: "refused" });
		const later = endpoint(200);
		expect(await ask(STALE_MS + 1, later.fetcher)).toEqual({ learned: false, why: "quiet" });
		expect(later.asked).toHaveLength(0);
		expect(await ask(31 * 60 * 1000, later.fetcher)).toEqual({ learned: true });
	});

	it("knows no endpoint of a provider without one", async () => {
		expect(await askUsageEndpoint({ home: home(), provider: "xai", login: login(), userAgent: "castro" })).toEqual({
			learned: false,
			why: "no endpoint",
		});
	});
});

describe("chatgptAccountId", () => {
	it("reads the account a ChatGPT access token was issued for", () => {
		expect(chatgptAccountId(jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "a-1" } }))).toBe("a-1");
		expect(chatgptAccountId("not-a-token")).toBeUndefined();
	});
});

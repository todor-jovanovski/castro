import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { readProviderLimits, writeProviderLimits } from "./limit-windows.ts";
import { askUsageEndpoint, STALE_MS } from "./usage-endpoint.ts";

const homes: string[] = [];
afterEach(() => {
	for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
	const dir = mkdtempSync("/tmp/castro-u-");
	homes.push(dir);
	return dir;
}

const answer = {
	limits: [
		{ kind: "session", percent_precise: 26.4, resets_at: "2026-12-04T10:59:59Z" },
		{ kind: "weekly_all", percent_precise: 39.7, resets_at: "2026-12-07T16:59:59Z" },
	],
};

function endpoint(status: number, body: unknown = answer) {
	const asked: { url: string; headers: Record<string, string> }[] = [];
	const fetcher = (async (url: string, init: { headers: Record<string, string> }) => {
		asked.push({ url, headers: init.headers });
		return new Response(JSON.stringify(body), { status });
	}) as unknown as typeof fetch;
	return { asked, fetcher };
}

describe("askUsageEndpoint", () => {
	it("asks with the login's token and shares the windows it answers", async () => {
		const dir = home();
		const { asked, fetcher } = endpoint(200);
		const learned = await askUsageEndpoint({
			home: dir,
			token: async () => "access-token",
			userAgent: "castro/0.2.0",
			fetch: fetcher,
			now: () => 1000,
		});
		expect(learned).toBe(true);
		expect(asked[0]?.url).toBe("https://api.anthropic.com/api/oauth/usage");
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

	it("leaves the endpoint alone while the shared numbers are fresh, or another agent asked lately", async () => {
		const dir = home();
		const { asked, fetcher } = endpoint(200);
		const ask = (now: number) =>
			askUsageEndpoint({ home: dir, token: async () => "t", userAgent: "castro", fetch: fetcher, now: () => now });
		writeProviderLimits({ provider: "anthropic", windows: [], updated: 1000, source: "response" }, dir);
		expect(await ask(1000 + STALE_MS - 1)).toBe(false);
		writeProviderLimits({ provider: "anthropic", windows: [], updated: 0, source: "response", checked: 5000 }, dir);
		expect(await ask(5000 + 1000)).toBe(false);
		expect(asked).toHaveLength(0);
		expect(await ask(5000 + STALE_MS)).toBe(true);
	});

	it("keeps quiet for a while after the endpoint refused", async () => {
		const dir = home();
		const refused = endpoint(429);
		const ask = (now: number, fetcher: typeof fetch) =>
			askUsageEndpoint({ home: dir, token: async () => "t", userAgent: "castro", fetch: fetcher, now: () => now });
		expect(await ask(0, refused.fetcher)).toBe(false);
		const later = endpoint(200);
		expect(await ask(STALE_MS + 1, later.fetcher)).toBe(false);
		expect(later.asked).toHaveLength(0);
		expect(await ask(31 * 60 * 1000, later.fetcher)).toBe(true);
	});
});

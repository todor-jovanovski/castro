import { describe, expect, it } from "vitest";
import { keyAccountName, loginFacts, suggestedName } from "./names.ts";

function jwt(payload: object): string {
	return `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;
}

describe("account names", () => {
	it("name a key after where it comes from", () => {
		expect(keyAccountName("anthropic", "ANTHROPIC_API_KEY")).toBe("ANTHROPIC_API_KEY");
		expect(keyAccountName("openrouter", "configured API key")).toBe("models.json: openrouter");
		expect(keyAccountName("anthropic", "workload identity federation")).toBe("anthropic: workload identity federation");
		expect(keyAccountName("llama.cpp", undefined)).toBe("llama.cpp: environment");
	});

	it("suggest a login's name from its email's domain and its plan, else the provider", () => {
		expect(suggestedName("anthropic", { email: "todor@company.com", plan: "claude_max" })).toBe("company-max");
		expect(suggestedName("anthropic", { email: "someone@gmail.com", plan: "claude_pro" })).toBe("personal-pro");
		expect(suggestedName("openai-codex", { email: "me@corp.example.org" })).toBe("corp");
		expect(suggestedName("anthropic", {})).toBe("anthropic");
	});

	it("learn the email, plan and account of an Anthropic login from its profile, and of a Codex login from its token", async () => {
		let asked: { url: string; authorization?: string } | undefined;
		const fetcher = (async (url: string, init: RequestInit) => {
			asked = { url, authorization: (init.headers as Record<string, string>).authorization };
			return Response.json({
				account: { uuid: "user-1", email: "todor@company.com" },
				organization: { uuid: "org-1", organization_type: "claude_team" },
			});
		}) as typeof fetch;
		const oauth = { type: "oauth" as const, access: "sk-ant-oat-token", refresh: "r", expires: 0 };
		expect(await loginFacts("anthropic", oauth, "castro/test", fetcher)).toEqual({
			email: "todor@company.com",
			plan: "claude_team",
			identity: "user-1/org-1",
		});
		expect(asked).toEqual({
			url: "https://api.anthropic.com/api/oauth/profile",
			authorization: "Bearer sk-ant-oat-token",
		});
		const codex = {
			...oauth,
			access: jwt({
				"https://api.openai.com/profile": { email: "me@corp.com" },
				"https://api.openai.com/auth": {
					chatgpt_plan_type: "plus",
					chatgpt_user_id: "user-2",
					chatgpt_account_id: "workspace-2",
				},
			}),
		};
		expect(await loginFacts("openai-codex", codex, "castro/test")).toEqual({
			email: "me@corp.com",
			plan: "plus",
			identity: "user-2/workspace-2",
		});
		// An API key, or a profile that cannot be had, says nothing.
		expect(await loginFacts("anthropic", { type: "api_key", key: "k" }, "castro/test", fetcher)).toEqual({});
		const failing = (async () => {
			throw new Error("offline");
		}) as typeof fetch;
		expect(await loginFacts("anthropic", oauth, "castro/test", failing)).toEqual({});
	});
});

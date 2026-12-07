// The providers' usage endpoints, which their own tools read a subscription's limit windows from without spending any of
// it: Anthropic's, as Claude Code's /usage reads it, ChatGPT's for a Codex login, as the Codex CLI does, GitHub's for a
// Copilot login, as VS Code's Copilot Chat does, and Kimi Coding's. Agents ask one when what all of them learned is a
// few minutes old, one at a time, by recording that they asked, and leave it alone for a while after it refused or
// failed; /usage asks those it shows when what is known is a minute old. Every request says it comes from Castro.
import { log } from "../log.ts";
import {
	type EndpointUsage,
	type ProviderLimits,
	readProviderLimits,
	windowsFromCodexUsage,
	windowsFromCopilotUser,
	windowsFromKimiUsages,
	windowsFromUsageEndpoint,
	writeProviderLimits,
} from "./limit-windows.ts";

/** How old the shared numbers may grow before an agent asks the usage endpoint again. */
export const STALE_MS = 5 * 60 * 1000;
const ENDPOINT_TIMEOUT_MS = 10_000;
/** How long no agent asks again after the endpoint refused, or failed. */
const QUIET_AFTER_REFUSAL_MS = 30 * 60 * 1000;
const QUIET_AFTER_FAILURE_MS = 10 * 60 * 1000;

/** What a usage endpoint needs of a login, as pi resolves and stores it. */
export interface UsageLogin {
	/** The login's access token or API key, which pi refreshes as it needs to. */
	token(): Promise<string | undefined>;
	/** The login as pi stores it, for what its token does not carry, as a Copilot login's GitHub token. */
	stored(): Record<string, unknown> | undefined;
	/** Where the provider's models are served, which tells a provider's own service from one in its place. */
	baseUrl?: string;
}

export interface UsageRequest {
	url: string;
	headers: Record<string, string>;
}

export interface UsageEndpoint {
	/** The endpoint's request for a login, or undefined when the login cannot ask it. */
	request(login: UsageLogin, userAgent: string): Promise<UsageRequest | undefined>;
	answer(body: unknown, now: number): EndpointUsage;
}

const ANTHROPIC_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const KIMI_USAGE_URL = "https://api.kimi.com/coding/v1/usages";

/** The ChatGPT account a Codex login's access token was issued for, which ChatGPT's endpoints ask for. */
export function chatgptAccountId(token: string): string | undefined {
	try {
		const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<
			string,
			{ chatgpt_account_id?: unknown } | undefined
		>;
		const id = payload["https://api.openai.com/auth"]?.chatgpt_account_id;
		return typeof id === "string" && id ? id : undefined;
	} catch {
		return undefined;
	}
}

/** The API host of the GitHub a Copilot login belongs to: GitHub's own, or a GitHub Enterprise one. */
function githubApi(enterpriseUrl: unknown): string {
	if (typeof enterpriseUrl !== "string" || !enterpriseUrl.trim()) return "https://api.github.com";
	const host = enterpriseUrl
		.trim()
		.replace(/^https?:\/\//, "")
		.replace(/\/.*$/, "");
	return `https://api.${host}`;
}

function sameOrigin(url: string | undefined, expected: string): boolean {
	if (!url) return true;
	try {
		return new URL(url).origin === new URL(expected).origin;
	} catch {
		return false;
	}
}

/** The providers whose subscription comes with an API key rather than a login, as pi's footer counts Kimi Coding's. */
export const SUBSCRIPTION_KEY_SERVICES: ReadonlySet<string> = new Set(["kimi-coding"]);

/** The usage endpoint of each provider whose subscription logins have one, by pi's id of the provider. */
export const USAGE_ENDPOINTS: Readonly<Record<string, UsageEndpoint>> = {
	anthropic: {
		async request(login, userAgent) {
			const token = await login.token();
			if (!token) return undefined;
			return {
				url: ANTHROPIC_USAGE_URL,
				headers: { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "user-agent": userAgent },
			};
		},
		answer: (body) => ({ windows: windowsFromUsageEndpoint(body) }),
	},
	"openai-codex": {
		async request(login, userAgent) {
			const token = await login.token();
			const stored = login.stored()?.accountId;
			const account = (token && chatgptAccountId(token)) ?? (typeof stored === "string" ? stored : undefined);
			if (!token || !account) return undefined;
			return {
				url: CODEX_USAGE_URL,
				headers: { authorization: `Bearer ${token}`, "chatgpt-account-id": account, "user-agent": userAgent },
			};
		},
		answer: (body, now) => windowsFromCodexUsage(body, now),
	},
	"github-copilot": {
		// The GitHub token the login keeps to renew its Copilot token, rather than the Copilot token itself.
		async request(login, userAgent) {
			const stored = login.stored();
			const githubToken = stored?.refresh;
			if (typeof githubToken !== "string" || !githubToken) return undefined;
			return {
				url: `${githubApi(stored?.enterpriseUrl)}/copilot_internal/user`,
				headers: { authorization: `token ${githubToken}`, accept: "application/json", "user-agent": userAgent },
			};
		},
		answer: (body) => windowsFromCopilotUser(body),
	},
	"kimi-coding": {
		// An API key: only ever sent to Kimi's own service, never to one that serves the provider's models in its place.
		async request(login, userAgent) {
			if (!sameOrigin(login.baseUrl, KIMI_USAGE_URL)) return undefined;
			const token = await login.token();
			if (!token) return undefined;
			return { url: KIMI_USAGE_URL, headers: { authorization: `Bearer ${token}`, "user-agent": userAgent } };
		},
		answer: (body) => windowsFromKimiUsages(body),
	},
};

export interface AskOptions {
	home: string;
	/** pi's id of the account's provider, under which what it answers is kept, as anthropic-2. */
	provider: string;
	/** The service whose endpoint is asked, as anthropic; the provider itself when unset. */
	service?: string;
	login: UsageLogin;
	userAgent: string;
	/** How old the shared numbers may be before it asks; STALE_MS by default. */
	staleMs?: number;
	fetch?: typeof fetch;
	now?: () => number;
}

/** What asking came to: new numbers, nothing to ask yet, or why it learned nothing. */
export type AskOutcome =
	| { learned: true }
	| { learned: false; why: "fresh" | "quiet" | "no endpoint" | "no login" | "nothing" }
	| { learned: false; why: "refused" | "failed"; error: string };

/** Whether the shared numbers are stale enough, and the endpoint not asked lately, for an agent to ask it. */
export function isDue(known: ProviderLimits | undefined, now: number, staleMs = STALE_MS): boolean {
	if (known && now - known.updated < staleMs) return false;
	if (known?.checked && now - known.checked < staleMs) return false;
	return !(known?.quietUntil && now < known.quietUntil);
}

/** Asks a provider's usage endpoint if it is due, and shares what it answers. */
export async function askUsageEndpoint(options: AskOptions): Promise<AskOutcome> {
	const { home, provider, login, userAgent } = options;
	const endpoint = USAGE_ENDPOINTS[options.service ?? provider];
	if (!endpoint) return { learned: false, why: "no endpoint" };
	const now = options.now ?? Date.now;
	const known = readProviderLimits(provider, home);
	if (known?.quietUntil && now() < known.quietUntil) return { learned: false, why: "quiet" };
	if (!isDue(known, now(), options.staleMs)) return { learned: false, why: "fresh" };
	// Claimed first, so the other agents leave it to this one.
	const claimed: ProviderLimits = {
		...known,
		provider,
		windows: known?.windows ?? [],
		updated: known?.updated ?? 0,
		source: known?.source ?? "usage endpoint",
		checked: now(),
		quietUntil: undefined,
	};
	writeProviderLimits(claimed, home);
	try {
		const request = await endpoint.request(login, userAgent);
		if (!request) return { learned: false, why: "no login" };
		const response = await (options.fetch ?? fetch)(request.url, {
			headers: request.headers,
			redirect: "error",
			signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS),
		});
		if (!response.ok) {
			const quiet = response.status === 429 ? QUIET_AFTER_REFUSAL_MS : QUIET_AFTER_FAILURE_MS;
			writeProviderLimits({ ...claimed, quietUntil: now() + quiet }, home);
			const error = `${provider}'s usage endpoint answered ${response.status}; asking again in ${quiet / 60_000} min`;
			log("usage", error, home);
			return { learned: false, why: response.status === 429 ? "refused" : "failed", error };
		}
		const usage = endpoint.answer(await response.json(), now());
		if (usage.windows.length === 0) return { learned: false, why: "nothing" };
		writeProviderLimits(
			{ ...claimed, ...usage, updated: now(), source: "usage endpoint", plan: usage.plan ?? known?.plan },
			home,
		);
		return { learned: true };
	} catch (error) {
		writeProviderLimits({ ...claimed, quietUntil: now() + QUIET_AFTER_FAILURE_MS }, home);
		const message = `asking ${provider}'s usage endpoint failed: ${(error as Error).message}`;
		log("usage", message, home);
		return { learned: false, why: "failed", error: message };
	}
}

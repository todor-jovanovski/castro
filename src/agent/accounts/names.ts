// What accounts are called: a key from the environment or models.json after where it comes from, and a new login by
// what its provider says of it, such as the domain of its email and its plan, so the usual login takes one Enter.
import type { Credential } from "@earendil-works/pi-ai";

/** pi's label of a key models.json configures for a provider. */
const MODELS_JSON_LABEL = "configured API key";

/** A key's account name: the environment variable it is read from, or where else it comes from. */
export function keyAccountName(provider: string, label: string | undefined): string {
	if (label && /^[A-Z][A-Z0-9_]*$/.test(label)) return label;
	if (label === MODELS_JSON_LABEL) return `models.json: ${provider}`;
	return `${provider}: ${label ?? "environment"}`;
}

/** Email providers people keep personal addresses at, whose domain says nothing of an employer. */
const PERSONAL_DOMAINS = new Set([
	"gmail.com",
	"googlemail.com",
	"outlook.com",
	"hotmail.com",
	"live.com",
	"icloud.com",
	"me.com",
	"mac.com",
	"yahoo.com",
	"proton.me",
	"protonmail.com",
	"pm.me",
	"fastmail.com",
	"hey.com",
	"aol.com",
	"gmx.com",
	"gmx.net",
	"yandex.com",
]);

/** What a provider says of a login: the email it is for and its plan, when it says. */
export interface LoginFacts {
	email?: string;
	plan?: string;
}

/** A name for a new login: the email's domain, or "personal", and the plan, as company-max; else the provider's id. */
export function suggestedName(provider: string, facts: LoginFacts): string {
	const domain = facts.email?.split("@")[1]?.toLowerCase();
	const who = domain ? (PERSONAL_DOMAINS.has(domain) ? "personal" : domain.split(".")[0]) : undefined;
	const plan = facts.plan
		?.toLowerCase()
		.replace(/^claude[_ -]?/, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
	const parts = [who, plan].filter((part): part is string => !!part);
	return parts.length > 0 ? parts.join("-") : provider;
}

function jwtClaims(token: string): Record<string, unknown> | undefined {
	try {
		const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as unknown;
		return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

const ANTHROPIC_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
const PROFILE_TIMEOUT_MS = 5_000;

/** What Anthropic's profile endpoint, which Claude Code reads, says of a subscription login. */
async function anthropicFacts(token: string, userAgent: string, fetcher: typeof fetch): Promise<LoginFacts> {
	const response = await fetcher(ANTHROPIC_PROFILE_URL, {
		headers: { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "user-agent": userAgent },
		redirect: "error",
		signal: AbortSignal.timeout(PROFILE_TIMEOUT_MS),
	});
	if (!response.ok) return {};
	const body = (await response.json()) as {
		account?: { email_address?: unknown; email?: unknown };
		organization?: { organization_type?: unknown };
	};
	const email = body.account?.email_address ?? body.account?.email;
	const plan = body.organization?.organization_type;
	return {
		email: typeof email === "string" ? email : undefined,
		plan: typeof plan === "string" ? plan : undefined,
	};
}

/** What a Codex login's token says of its ChatGPT account. */
function codexFacts(token: string): LoginFacts {
	const claims = jwtClaims(token);
	const profile = claims?.["https://api.openai.com/profile"] as { email?: unknown } | undefined;
	const auth = claims?.["https://api.openai.com/auth"] as { chatgpt_plan_type?: unknown } | undefined;
	return {
		email: typeof profile?.email === "string" ? profile.email : undefined,
		plan: typeof auth?.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : undefined,
	};
}

/** What the provider says of a new login, for its suggested name; nothing when it says nothing, or cannot be asked. */
export async function loginFacts(
	provider: string,
	credential: Credential,
	userAgent: string,
	fetcher: typeof fetch = fetch,
): Promise<LoginFacts> {
	if (credential.type !== "oauth") return {};
	try {
		if (provider === "anthropic") return await anthropicFacts(credential.access, userAgent, fetcher);
		if (provider === "openai-codex") return codexFacts(credential.access);
	} catch {}
	return {};
}

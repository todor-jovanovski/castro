// Limit hits (docs/phase-3-plan.md step 3): a failed answer whose account reached a limit of its subscription, or ran out
// of credit, rather than a request rate pi waits out and retries. What ran out and when it resets come from the
// response's headers where the provider sends them, Anthropic's unified ones and Codex's, told by their names so a
// gateway that copies them counts too; otherwise from the error's words: ChatGPT's usage limit, a spent quota or credit,
// or a wait the provider asks for that pi will not make.
import { resetText } from "../tui/meters.ts";
import { type LimitWindow, providerOfHeaders, windowsFromHeaders } from "./limit-windows.ts";

export interface LimitHit {
	/** What ran out, as "hit its 5-hour limit" reads it: 5-hour limit, weekly limit, usage limit. */
	what: string;
	/** A limit of the subscription's, or the account's credit, which has no reset. */
	kind: "limit" | "credit";
	resetsAt?: number;
	/** The model the limit binds, when it binds one family of models rather than the whole account. */
	model?: string;
}

export interface FailedAnswer {
	/** The status and headers of the failed request's response, where the provider reported them. */
	status?: number;
	headers?: Readonly<Record<string, string>>;
	errorMessage: string;
	/** The id of the model the request was for. */
	model: string;
	now: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function lowerCased(headers: Readonly<Record<string, string>>): Record<string, string> {
	const lower: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
	return lower;
}

function number(value: string | undefined): number | undefined {
	if (value === undefined || value.trim() === "") return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

/** The window of Anthropic's per-window headers a claim names: five_hour is 5h, seven_day_opus is 7d_opus. */
function claimWindow(claim: string): string | undefined {
	if (claim === "five_hour") return "5h";
	if (claim.startsWith("seven_day")) return `7d${claim.slice("seven_day".length)}`;
	return undefined;
}

/**
 * A rejected request in Anthropic's unified headers: the representative claim names the window that ran out, which
 * binds the account, or for a weekly limit of one family of models, as seven_day_opus, only that family.
 */
function anthropicHit(headers: Record<string, string>, model: string): LimitHit | undefined {
	if (headers["anthropic-ratelimit-unified-status"]?.toLowerCase() !== "rejected") return undefined;
	const claim = headers["anthropic-ratelimit-unified-representative-claim"] ?? "";
	const window = claimWindow(claim);
	const reset =
		number(headers["anthropic-ratelimit-unified-reset"]) ??
		(window === undefined ? undefined : number(headers[`anthropic-ratelimit-unified-${window}-reset`]));
	const base = { kind: "limit" as const, ...(reset === undefined ? {} : { resetsAt: reset * 1000 }) };
	if (claim === "five_hour") return { ...base, what: "5-hour limit" };
	if (claim === "seven_day") return { ...base, what: "weekly limit" };
	if (claim.startsWith("seven_day_")) return { ...base, what: `weekly limit for ${model}`, model };
	if (claim === "overage") return { ...base, what: "extra usage limit" };
	return { ...base, what: "usage limit" };
}

function windowWhat(window: LimitWindow): string {
	if (window.kind === "session") return "5-hour limit";
	if (window.kind === "weekly") return "weekly limit";
	return `${window.label} limit`;
}

/** A request Codex refused with one of its windows used up: the one that resets last is the one that binds. */
function codexHit(headers: Record<string, string>, status: number | undefined, now: number): LimitHit | undefined {
	if (status !== 429 || providerOfHeaders(headers) !== "openai-codex") return undefined;
	const spent = windowsFromHeaders(headers, now).filter((window) => window.used >= 100);
	const binding = spent.reduce<LimitWindow | undefined>(
		(last, window) => (!last || (window.resetsAt ?? 0) > (last.resetsAt ?? 0) ? window : last),
		undefined,
	);
	if (!binding) return undefined;
	return { kind: "limit", what: windowWhat(binding), ...(binding.resetsAt ? { resetsAt: binding.resetsAt } : {}) };
}

/** A limit hit the response's headers tell, before any words. */
function headerHit(answer: FailedAnswer): LimitHit | undefined {
	if (!answer.headers) return undefined;
	const headers = lowerCased(answer.headers);
	return anthropicHit(headers, answer.model) ?? codexHit(headers, answer.status, answer.now);
}

/** Credit spent: OpenAI's insufficient_quota, Anthropic's credit balance, a gateway's budget or payment. */
const CREDIT =
	/insufficient_quota|credit balance|out of credits?\b|out of budget|payment required|purchase (?:more )?credits/i;
/**
 * A plan's usage limit or quota: ChatGPT's usage limit for a Codex login, OpenCode's, a quota or allowance exceeded,
 * and Z.ai's code 1308, which pi also counts as account limits rather than retrying them.
 */
const USAGE_LIMIT =
	/usage.?limit|GoUsageLimitError|FreeUsageLimitError|quota.?exceeded|exceeded (?:your|the) .{0,40}(?:quota|allowance)|"code"\s*:\s*"?1308(?![0-9])/i;
const BILLING = /\bbilling\b/i;
/** pi-ai's error for a provider that asks to wait longer than it waits by itself. */
const LONG_WAIT = /Server requested (\d+)s retry delay/;

/** When a limit resets, as the error's words give it: in so many minutes, or at a time in seconds since the epoch. */
function resetInWords(text: string, now: number): number | undefined {
	const minutes = number(/try again in ~?\s*(\d+)\s*min/i.exec(text)?.[1]);
	if (minutes !== undefined) return now + minutes * MINUTE;
	const at = number(/"resets_at"\s*:\s*(\d{9,})/.exec(text)?.[1]);
	if (at !== undefined) return at * 1000;
	const after = number(/"resets_in_seconds"\s*:\s*(\d+)/.exec(text)?.[1]);
	return after === undefined ? undefined : now + after * 1000;
}

/** A limit hit the error's words tell. */
function wordsHit(answer: FailedAnswer): LimitHit | undefined {
	const text = answer.errorMessage;
	const resetsAt = resetInWords(text, answer.now);
	const reset = resetsAt === undefined ? {} : { resetsAt };
	if (CREDIT.test(text)) return { kind: "credit", what: "credit" };
	if (USAGE_LIMIT.test(text)) return { kind: "limit", what: "usage limit", ...reset };
	if (BILLING.test(text)) return { kind: "credit", what: "credit" };
	const wait = number(LONG_WAIT.exec(text)?.[1]);
	if (wait !== undefined) return { kind: "limit", what: "request limit", resetsAt: answer.now + wait * 1000 };
	return undefined;
}

/** Whether a failed answer hit a limit of its account, and which; a request rate pi retries is none. */
export function limitHit(answer: FailedAnswer): LimitHit | undefined {
	return headerHit(answer) ?? wordsHit(answer);
}

/**
 * Whether a response's headers say its account has reached a limit, and until when, or nothing when they say nothing
 * of it; a limit of one family of models leaves the account usable.
 */
export function limitedFromHeaders(
	headers: Readonly<Record<string, string>>,
	status: number,
	now: number,
): { limited: boolean; until?: number } | undefined {
	const hit = headerHit({ headers, status, errorMessage: "", model: "", now });
	if (hit) return hit.model !== undefined ? { limited: false } : { limited: true, until: hit.resetsAt };
	const lower = lowerCased(headers);
	const tells = lower["anthropic-ratelimit-unified-status"] !== undefined || providerOfHeaders(headers) !== undefined;
	return tells ? { limited: false } : undefined;
}

function clock(time: number): string {
	const date = new Date(time);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** When a limit resets, as a sentence goes on: at 15:00, in 2h 13m; on Mon 09:00; within a minute. */
export function resetsWhen(resetsAt: number, now: number): string {
	const left = resetsAt - now;
	if (left < MINUTE) return "within a minute";
	if (left < DAY) return `at ${clock(resetsAt)}, in ${resetText(resetsAt, now)}`;
	return `on ${resetText(resetsAt, now)}`;
}

/**
 * What an account hit, in words pi does not take for a request it may retry: work-claude hit its 5-hour limit, which
 * resets at 15:00, in 2h 13m.
 */
export function limitText(account: string, hit: LimitHit, now: number): string {
	const head = hit.kind === "credit" ? `${account} ran out of credit` : `${account} hit its ${hit.what}`;
	const reset = hit.resetsAt === undefined ? "" : `, which resets ${resetsWhen(hit.resetsAt, now)}`;
	const others = hit.model !== undefined ? "; its other models go on" : "";
	return `${head}${reset}${others}`;
}

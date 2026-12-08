// Limit windows (CONTEXT.md, the spec's "Usage"): how much of a subscription's 5-hour, weekly and monthly allowances is
// used, and when each resets. They come from the limit information providers return with each response, and from the
// providers' usage endpoints, and every agent shares what it last learned, in ~/.castro/usage/limit-windows, one file
// per provider, so every agent, the orchestrator and /usage show the same numbers.
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";

export type WindowKind = "session" | "weekly" | "weekly-scoped" | "monthly" | "other";

export interface LimitWindow {
	kind: WindowKind;
	/** As the status line names it: 5h, week, a scoped weekly limit's model, such as Fable, or what a month's counts. */
	label: string;
	/** How much of it is used, in percent; more than 100 past the limit. */
	used: number;
	/** When it resets, in milliseconds since the epoch. */
	resetsAt?: number;
	/** How long it lasts, in milliseconds, which tells how far into it you are. */
	length?: number;
}

export interface ProviderLimits {
	provider: string;
	windows: LimitWindow[];
	/** When the numbers were learned, in milliseconds since the epoch. */
	updated: number;
	source: "response" | "usage endpoint";
	/** The subscription's plan, where the provider tells it, such as plus or individual. */
	plan?: string;
	/** Whether the provider said the account has reached a limit. */
	limited?: boolean;
	/** When that limit resets, where the provider said. */
	limitedUntil?: number;
	/** When the usage endpoint was last asked, answered or not. */
	checked?: number;
	/** No asking the usage endpoint until then, after it refused. */
	quietUntil?: number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const SESSION_WINDOW_MS = 5 * HOUR;
export const WEEKLY_WINDOW_MS = 7 * DAY;

export function limitWindowsDir(home: string = homedir()): string {
	return join(home, ".castro", "usage", "limit-windows");
}

function limitsFile(provider: string, home: string): string {
	return join(limitWindowsDir(home), `${provider.replace(/[^\w.-]/g, "_")}.json`);
}

export function readProviderLimits(provider: string, home: string = homedir()): ProviderLimits | undefined {
	try {
		const limits = JSON.parse(readFileSync(limitsFile(provider, home), "utf8")) as ProviderLimits;
		return Array.isArray(limits.windows) ? limits : undefined;
	} catch {
		return undefined;
	}
}

export function writeProviderLimits(limits: ProviderLimits, home: string = homedir()): void {
	writeFileAtomically(limitsFile(limits.provider, home), `${JSON.stringify(limits, null, "\t")}\n`);
}

/** Whether an account has reached a limit, as last learned, and its reset has not come yet. */
export function isLimited(limits: ProviderLimits | undefined, now: number): boolean {
	return limits?.limited === true && (limits.limitedUntil === undefined || limits.limitedUntil > now);
}

export function forgetProviderLimits(provider: string, home: string = homedir()): void {
	rmSync(limitsFile(provider, home), { force: true });
}

/**
 * New windows over what was known: each window learned replaces the one of the same kind and label, and the rest are
 * kept, as a response's headers carry the 5-hour and weekly windows but not the scoped ones the endpoint knows.
 */
export function mergeWindows(known: readonly LimitWindow[], learned: readonly LimitWindow[]): LimitWindow[] {
	const key = (window: LimitWindow) => `${window.kind}:${window.label}`;
	const learnedKeys = new Set(learned.map(key));
	return [...learned, ...known.filter((window) => !learnedKeys.has(key(window)))].sort(byKind);
}

const KIND_ORDER: Record<WindowKind, number> = { session: 0, weekly: 1, "weekly-scoped": 2, monthly: 3, other: 4 };

/** The windows a status line shows for a provider: its 5-hour and weekly ones, or else its monthly ones. */
export function mainWindows(windows: readonly LimitWindow[]): LimitWindow[] {
	const main = windows.filter((window) => window.kind === "session" || window.kind === "weekly");
	return main.length > 0 ? main : windows.filter((window) => window.kind === "monthly");
}

function byKind(a: LimitWindow, b: LimitWindow): number {
	return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label);
}

/** A window as it is at a time: one whose reset has passed is empty until the provider says otherwise. */
export function windowAt(window: LimitWindow, now: number): LimitWindow {
	if (window.resetsAt === undefined || window.resetsAt > now) return window;
	const length = window.length;
	// The next reset follows the last by the window's length, as long as nothing is used.
	const resetsAt =
		length && window.kind !== "session" && window.kind !== "monthly"
			? window.resetsAt + Math.ceil((now - window.resetsAt) / length) * length
			: undefined;
	return { ...window, used: 0, resetsAt };
}

/** How far into a window a time is, from 0 to 1, when its length and reset are known. */
export function elapsedShare(window: LimitWindow, now: number): number | undefined {
	if (window.resetsAt === undefined || !window.length) return undefined;
	const share = 1 - (window.resetsAt - now) / window.length;
	return Math.min(1, Math.max(0, share));
}

/** The window closest to running out. */
export function tightestWindow(windows: readonly LimitWindow[]): LimitWindow | undefined {
	return windows.reduce<LimitWindow | undefined>(
		(tightest, window) => (!tightest || window.used > tightest.used ? window : tightest),
		undefined,
	);
}

function number(value: string | undefined): number | undefined {
	if (value === undefined || value.trim() === "") return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

/** A window from Anthropic's unified headers' name for it: 5h, 7d, or 7d_ with a model's family. */
function anthropicWindow(id: string): Pick<LimitWindow, "kind" | "label" | "length"> | undefined {
	if (id === "5h") return { kind: "session", label: "5h", length: SESSION_WINDOW_MS };
	if (id === "7d") return { kind: "weekly", label: "week", length: WEEKLY_WINDOW_MS };
	const scoped = /^7d_(\w+)$/.exec(id)?.[1];
	if (scoped) return { kind: "weekly-scoped", label: capitalize(scoped), length: WEEKLY_WINDOW_MS };
	return undefined;
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A window from the length Codex's headers give in minutes. */
function codexWindow(minutes: number | undefined): Pick<LimitWindow, "kind" | "label" | "length"> {
	if (minutes === 300) return { kind: "session", label: "5h", length: SESSION_WINDOW_MS };
	if (minutes === 10080) return { kind: "weekly", label: "week", length: WEEKLY_WINDOW_MS };
	if (minutes === undefined) return { kind: "other", label: "limit" };
	const label = minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
	return { kind: "other", label, length: minutes * 60_000 };
}

/** The provider whose limit windows a response's headers carry, from the headers' names alone. */
export function providerOfHeaders(headers: Readonly<Record<string, string>>): string | undefined {
	const names = Object.keys(headers).map((name) => name.toLowerCase());
	if (names.some((name) => name.startsWith("anthropic-ratelimit-unified-"))) return "anthropic";
	if (names.some((name) => name.startsWith("x-codex-"))) return "openai-codex";
	return undefined;
}

/**
 * The limit windows a response's headers carry, if any: Anthropic's unified headers for a subscription login, as
 * anthropic-ratelimit-unified-5h-utilization, a share from 0 to 1, with -5h-reset in seconds since the epoch, and Codex's
 * x-codex-primary-used-percent and x-codex-secondary-used-percent with their window's length and reset.
 */
export function windowsFromHeaders(headers: Readonly<Record<string, string>>, now: number): LimitWindow[] {
	const lower: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
	const windows: LimitWindow[] = [];
	for (const [name, value] of Object.entries(lower)) {
		const id = /^anthropic-ratelimit-unified-(.+)-utilization$/.exec(name)?.[1];
		const window = id && anthropicWindow(id);
		const share = number(value);
		if (!window || share === undefined) continue;
		const reset = number(lower[`anthropic-ratelimit-unified-${id}-reset`]);
		windows.push({ ...window, used: share * 100, resetsAt: reset === undefined ? undefined : reset * 1000 });
	}
	for (const which of ["primary", "secondary"]) {
		const used = number(lower[`x-codex-${which}-used-percent`]);
		if (used === undefined) continue;
		const window = codexWindow(number(lower[`x-codex-${which}-window-minutes`]));
		const resetAt = number(lower[`x-codex-${which}-reset-at`]);
		const resetAfter = number(lower[`x-codex-${which}-reset-after-seconds`]);
		const resetsAt =
			resetAt !== undefined ? resetAt * 1000 : resetAfter !== undefined ? now + resetAfter * 1000 : undefined;
		windows.push({ ...window, used, resetsAt });
	}
	return windows.sort(byKind);
}

interface EndpointWindow {
	utilization?: number | null;
	utilization_precise?: number | null;
	resets_at?: string | null;
}

interface EndpointLimit {
	kind?: string;
	percent?: number | null;
	percent_precise?: number | null;
	resets_at?: string | null;
	scope?: { model?: { display_name?: string | null } | null } | null;
}

function time(value: string | null | undefined): number | undefined {
	if (!value) return undefined;
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * The limit windows Anthropic's usage endpoint answers with, as Claude Code's /usage shows them: its list of limits
 * where it has one, or else its five_hour and seven_day windows, in percent.
 */
export function windowsFromUsageEndpoint(body: unknown): LimitWindow[] {
	const answer = (body ?? {}) as { limits?: EndpointLimit[] | null } & Record<string, EndpointWindow | null>;
	if (Array.isArray(answer.limits) && answer.limits.length > 0) {
		return answer.limits
			.flatMap((limit): LimitWindow[] => {
				const used = limit.percent_precise ?? limit.percent;
				if (typeof used !== "number") return [];
				const resetsAt = time(limit.resets_at);
				if (limit.kind === "session")
					return [{ kind: "session", label: "5h", used, resetsAt, length: SESSION_WINDOW_MS }];
				if (limit.kind === "weekly_all") {
					return [{ kind: "weekly", label: "week", used, resetsAt, length: WEEKLY_WINDOW_MS }];
				}
				if (limit.kind === "weekly_scoped") {
					const label = limit.scope?.model?.display_name ?? "scoped";
					return [{ kind: "weekly-scoped", label, used, resetsAt, length: WEEKLY_WINDOW_MS }];
				}
				return [];
			})
			.sort(byKind);
	}
	const windows: LimitWindow[] = [];
	const named: [string, Pick<LimitWindow, "kind" | "label" | "length">][] = [
		["five_hour", { kind: "session", label: "5h", length: SESSION_WINDOW_MS }],
		["seven_day", { kind: "weekly", label: "week", length: WEEKLY_WINDOW_MS }],
		["seven_day_opus", { kind: "weekly-scoped", label: "Opus", length: WEEKLY_WINDOW_MS }],
		["seven_day_sonnet", { kind: "weekly-scoped", label: "Sonnet", length: WEEKLY_WINDOW_MS }],
	];
	for (const [name, window] of named) {
		const entry = answer[name];
		const used = entry?.utilization_precise ?? entry?.utilization;
		if (typeof used !== "number") continue;
		windows.push({ ...window, used, resetsAt: time(entry?.resets_at) });
	}
	return windows;
}

/** What a usage endpoint answers: the windows, with the plan and whether a limit is reached where it tells them. */
export interface EndpointUsage {
	windows: LimitWindow[];
	plan?: string;
	limited?: boolean;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** A number a JSON answer gives as a number or a string of one. */
function numeric(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
	return typeof value === "string" ? number(value) : undefined;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** One of the windows ChatGPT's usage endpoint gives, with its length in seconds and its reset. */
function codexEndpointWindow(value: unknown, now: number): LimitWindow | undefined {
	const window = record(value);
	const used = numeric(window?.used_percent);
	if (!window || used === undefined) return undefined;
	const seconds = numeric(window.limit_window_seconds);
	const resetAt = numeric(window.reset_at);
	const resetAfter = numeric(window.reset_after_seconds);
	const resetsAt =
		resetAt !== undefined && resetAt > 0
			? resetAt * 1000
			: resetAfter !== undefined
				? now + resetAfter * 1000
				: undefined;
	return { ...codexWindow(seconds === undefined ? undefined : seconds / 60), used, resetsAt };
}

/**
 * The limit windows ChatGPT's usage endpoint answers with for a Codex login, as the Codex CLI reads them: the plan's
 * windows, told apart by their length, since a plan with only a weekly one gives it first, and the limits of single
 * models, as scoped ones.
 */
export function windowsFromCodexUsage(body: unknown, now: number): EndpointUsage {
	const answer = record(body);
	const limits = record(answer?.rate_limit);
	const windows = [limits?.primary_window, limits?.secondary_window].flatMap((value) => {
		const window = codexEndpointWindow(value, now);
		return window ? [window] : [];
	});
	for (const value of Array.isArray(answer?.additional_rate_limits) ? answer.additional_rate_limits : []) {
		const additional = record(value);
		const name = text(additional?.limit_name) ?? text(additional?.metered_feature);
		const rateLimit = record(additional?.rate_limit);
		if (!name || !rateLimit) continue;
		for (const window of [rateLimit.primary_window, rateLimit.secondary_window]) {
			const parsed = codexEndpointWindow(window, now);
			if (!parsed) continue;
			const weekly = parsed.kind === "weekly";
			windows.push({
				...parsed,
				kind: weekly ? "weekly-scoped" : "other",
				label: weekly ? name : `${name} ${parsed.label}`,
			});
		}
	}
	return {
		windows: windows.sort(byKind),
		plan: text(answer?.plan_type),
		limited: limits?.limit_reached === true || limits?.allowed === false,
	};
}

const COPILOT_QUOTAS: Record<string, string> = {
	premium_interactions: "premium",
	chat: "chat",
	completions: "completions",
};

/** The month before a reset, as GitHub counts a Copilot quota's month. */
function monthBefore(resetsAt: number): number {
	const start = new Date(resetsAt);
	start.setUTCMonth(start.getUTCMonth() - 1);
	return resetsAt - start.getTime();
}

/**
 * The monthly quotas GitHub's copilot_internal/user answers with for a Copilot login, as VS Code's Copilot Chat reads
 * them: each quota of quota_snapshots with a limit, premium requests first, until quota_reset_date.
 */
export function windowsFromCopilotUser(body: unknown): EndpointUsage {
	const answer = record(body);
	const resetsAt = time(text(answer?.quota_reset_date_utc) ?? text(answer?.quota_reset_date));
	const snapshots = record(answer?.quota_snapshots) ?? {};
	const windows: LimitWindow[] = [];
	for (const [id, value] of Object.entries(snapshots)) {
		const snapshot = record(value);
		const remaining = numeric(snapshot?.percent_remaining);
		const entitlement = numeric(snapshot?.entitlement);
		if (!snapshot || snapshot.unlimited === true || remaining === undefined || !entitlement) continue;
		windows.push({
			kind: "monthly",
			label: COPILOT_QUOTAS[id] ?? id.replaceAll("_", " "),
			used: Math.max(0, 100 - remaining),
			resetsAt,
			length: resetsAt === undefined ? undefined : monthBefore(resetsAt),
		});
	}
	const order = Object.values(COPILOT_QUOTAS);
	const rank = (label: string) => (order.includes(label) ? order.indexOf(label) : order.length);
	return {
		windows: windows.sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label)),
		plan: text(answer?.copilot_plan),
	};
}

const KIMI_UNIT_MINUTES: Record<string, number> = {
	TIME_UNIT_MINUTE: 1,
	TIME_UNIT_HOUR: 60,
	TIME_UNIT_DAY: 1440,
	TIME_UNIT_WEEK: 10080,
	TIME_UNIT_MONTH: 43200,
};

/** A Kimi quota's share used, from its limit and what is used or left, all of which Kimi gives as strings. */
function kimiUsed(detail: Record<string, unknown> | undefined): number | undefined {
	const limit = numeric(detail?.limit);
	if (!limit || limit <= 0) return undefined;
	const used = numeric(detail?.used);
	const remaining = numeric(detail?.remaining);
	if (used !== undefined) return (used / limit) * 100;
	return remaining === undefined ? undefined : ((limit - remaining) / limit) * 100;
}

/**
 * The quotas Kimi Coding's usage endpoint answers with: the plan's weekly quota, and its shorter windows with their
 * length, such as the 5-hour one.
 */
export function windowsFromKimiUsages(body: unknown): EndpointUsage {
	const answer = record(body);
	const windows: LimitWindow[] = [];
	const weekly = record(answer?.usage);
	const weeklyUsed = kimiUsed(weekly);
	if (weeklyUsed !== undefined) {
		windows.push({
			kind: "weekly",
			label: "week",
			used: weeklyUsed,
			resetsAt: time(text(weekly?.resetTime)),
			length: WEEKLY_WINDOW_MS,
		});
	}
	for (const value of Array.isArray(answer?.limits) ? answer.limits : []) {
		const limit = record(value);
		const window = record(limit?.window);
		const detail = record(limit?.detail);
		const used = kimiUsed(detail);
		const duration = numeric(window?.duration);
		const unit = KIMI_UNIT_MINUTES[text(window?.timeUnit) ?? ""];
		if (used === undefined || !duration || !unit) continue;
		const minutes = duration * unit;
		const shape: Pick<LimitWindow, "kind" | "label" | "length"> =
			minutes === 43200 ? { kind: "monthly", label: "month", length: 30 * DAY } : codexWindow(minutes);
		if (windows.some((known) => known.kind === shape.kind && known.label === shape.label)) continue;
		windows.push({ ...shape, used, resetsAt: time(text(detail?.resetTime)) });
	}
	return { windows: windows.sort(byKind) };
}

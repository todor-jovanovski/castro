// Limit windows (CONTEXT.md, the spec's "Usage"): how much of a subscription's 5-hour and weekly allowances is used,
// and when each resets. They come from the limit information providers return with each response, and from Anthropic's
// usage endpoint, and every agent shares what it last learned, in ~/.castro/usage/limit-windows, one file per provider,
// so every agent and the orchestrator show the same numbers.
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";

export type WindowKind = "session" | "weekly" | "weekly-scoped" | "other";

export interface LimitWindow {
	kind: WindowKind;
	/** As the status line names it: 5h, week, or a scoped weekly limit's model, such as Fable. */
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
	/** When the usage endpoint was last asked, answered or not. */
	checked?: number;
	/** No asking the usage endpoint until then, after it refused. */
	quietUntil?: number;
}

const HOUR = 60 * 60 * 1000;
export const SESSION_WINDOW_MS = 5 * HOUR;
export const WEEKLY_WINDOW_MS = 7 * 24 * HOUR;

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

const KIND_ORDER: Record<WindowKind, number> = { session: 0, weekly: 1, "weekly-scoped": 2, other: 3 };

function byKind(a: LimitWindow, b: LimitWindow): number {
	return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label);
}

/** A window as it is at a time: one whose reset has passed is empty until the provider says otherwise. */
export function windowAt(window: LimitWindow, now: number): LimitWindow {
	if (window.resetsAt === undefined || window.resetsAt > now) return window;
	const length = window.length;
	// The next reset follows the last by the window's length, as long as nothing is used.
	const resetsAt =
		length && window.kind !== "session"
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

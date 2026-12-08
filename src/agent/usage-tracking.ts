// The agent's side of limit windows (the spec's "Usage"): it reads them from the headers of every provider response,
// and asks the usage endpoint of the provider its model is on, when what all agents learned is a few minutes old, so the
// numbers are there before the first message and follow what you use elsewhere. Agents share what they learn in
// ~/.castro/usage/limit-windows, and at most one asks an endpoint at a time. /usage shows every subscription you are
// logged in to, and asks each one's endpoint as it opens.
import { mkdirSync, readFileSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { thisBuild } from "../cli/version.ts";
import { log } from "../log.ts";
import { piRunsOffline } from "../offline.ts";
import { type LimitHit, limitedFromHeaders } from "../usage/limit-hits.ts";
import {
	limitWindowsDir,
	mergeWindows,
	type ProviderLimits,
	providerOfHeaders,
	readProviderLimits,
	windowsFromHeaders,
	writeProviderLimits,
} from "../usage/limit-windows.ts";
import {
	type AskOutcome,
	askUsageEndpoint,
	STALE_MS,
	SUBSCRIPTION_KEY_SERVICES,
	USAGE_ENDPOINTS,
	type UsageLogin,
} from "../usage/usage-endpoints.ts";
import { serviceOf } from "./accounts/known-accounts.ts";
import { isVirtualModel, limitsModel, type Model } from "./routed-model.ts";

const home = homedir();
const listeners = new Set<() => void>();
let watcher: ReturnType<typeof watch> | undefined;

/** Calls back whenever any agent learns new limit windows; returns how to stop. */
export function onLimitWindowsChange(listener: () => void): () => void {
	listeners.add(listener);
	watchShared();
	return () => listeners.delete(listener);
}

function notify(): void {
	for (const listener of listeners) listener();
}

/** Watches the shared folder, so what other agents learn shows here too. */
function watchShared(): void {
	if (watcher) return;
	try {
		const dir = limitWindowsDir(home);
		// The folder must exist to be watched; an empty one costs nothing.
		mkdirSync(dir, { recursive: true });
		watcher = watch(dir, { persistent: false }, () => notify());
		watcher.on("error", () => {
			watcher?.close();
			watcher = undefined;
		});
	} catch {
		watcher = undefined;
	}
}

/** Limits with whether the account has reached one, and until when. */
function withLimit(limits: ProviderLimits, limited: boolean, until: number | undefined): ProviderLimits {
	const { limited: _limited, limitedUntil: _until, ...rest } = limits;
	return limited ? { ...rest, limited: true, ...(until ? { limitedUntil: until } : {}) } : rest;
}

/**
 * Records the windows a response carried, over what was known of its provider, and whether it says the account has
 * reached a limit, as a refused request does and the next one answered undoes.
 */
function learnFromResponse(provider: string, status: number, headers: Record<string, string>): void {
	const now = Date.now();
	const windows = windowsFromHeaders(headers, now);
	const limited = limitedFromHeaders(headers, status, now);
	const known = readProviderLimits(provider, home);
	const unchanged =
		!limited ||
		(limited.limited
			? known?.limited === true && known.limitedUntil === limited.until
			: known?.limited !== true && known?.limitedUntil === undefined);
	if (windows.length === 0 && unchanged) return;
	let next: ProviderLimits = known
		? { ...known, provider }
		: { provider, windows: [], updated: now, source: "response" };
	if (windows.length > 0) {
		next = { ...next, windows: mergeWindows(known?.windows ?? [], windows), updated: now, source: "response" };
	}
	if (limited) next = withLimit(next, limited.limited, limited.until);
	writeProviderLimits(next, home);
	notify();
}

/** Records that an account reached a limit, as a failed answer's words told, until its reset where they said. */
export function recordLimitHit(provider: string, hit: LimitHit): void {
	if (hit.model !== undefined) return;
	const known = readProviderLimits(provider, home) ?? {
		provider,
		windows: [],
		updated: Date.now(),
		source: "response",
	};
	writeProviderLimits(withLimit(known, true, hit.resetsAt), home);
	notify();
}

/** Whether you are logged in to a provider with a subscription, whose limit windows Castro shows. */
export function hasSubscription(ctx: ExtensionContext, provider: string): boolean {
	const registry = ctx.modelRegistry;
	if (SUBSCRIPTION_KEY_SERVICES.has(serviceOf(provider))) return registry.getProviderAuthStatus(provider).configured;
	return (
		registry.isUsingOAuth({ provider } as Model) && registry.getProvider(provider)?.auth.oauth?.isSubscription === true
	);
}

/** Every provider you are logged in to with a subscription, in the order pi lists them. */
export function subscriptionProviders(ctx: ExtensionContext): string[] {
	const providers = new Set([
		...ctx.modelRegistry.getAll().map((model) => model.provider),
		...ctx.modelRegistry.getRegisteredProviderIds(),
	]);
	return [...providers].filter((provider) => hasSubscription(ctx, provider));
}

/** The logins pi keeps, in its auth.json, read afresh, since pi rewrites them as it refreshes tokens. */
function storedLogin(provider: string): Record<string, unknown> | undefined {
	try {
		const logins = JSON.parse(readFileSync(join(getAgentDir(), "auth.json"), "utf8")) as Record<string, unknown>;
		const login = logins[provider];
		return typeof login === "object" && login !== null ? (login as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

function loginOf(ctx: ExtensionContext, provider: string): UsageLogin {
	return {
		token: () => ctx.modelRegistry.getApiKeyForProvider(provider),
		stored: () => storedLogin(provider),
		baseUrl: ctx.modelRegistry.getAll().find((model) => model.provider === provider)?.baseUrl,
	};
}

const asking = new Map<string, Promise<AskOutcome>>();

/**
 * Asks a provider's usage endpoint for a subscription you are logged in to, when what is known is older than staleMs,
 * one request at a time in this agent; offline, it asks nothing.
 */
export function refreshUsage(ctx: ExtensionContext, provider: string, staleMs = STALE_MS): Promise<AskOutcome> {
	const service = serviceOf(provider);
	if (!USAGE_ENDPOINTS[service]) return Promise.resolve({ learned: false, why: "no endpoint" });
	if (piRunsOffline() || !hasSubscription(ctx, provider)) return Promise.resolve({ learned: false, why: "no login" });
	const running = asking.get(provider);
	if (running) return running;
	const ask = askUsageEndpoint({
		home,
		provider,
		service,
		login: loginOf(ctx, provider),
		userAgent: `castro/${thisBuild()}`,
		staleMs,
	})
		.then((outcome) => {
			if (outcome.learned) notify();
			return outcome;
		})
		.catch((error: Error): AskOutcome => {
			log("usage", `could not share what ${provider}'s usage endpoint answered: ${error.message}`);
			return { learned: false, why: "failed", error: error.message };
		})
		.finally(() => asking.delete(provider));
	asking.set(provider, ask);
	return ask;
}

/** Whether asking a provider is under way in this agent. */
export function isRefreshing(provider: string): boolean {
	return asking.has(provider);
}

/** Asks the usage endpoint of the provider the session's model is on, when the shared numbers are stale. */
function refreshSessionProvider(ctx: ExtensionContext): void {
	const provider = limitsModel(ctx)?.provider;
	if (provider) void refreshUsage(ctx, provider);
}

let timer: NodeJS.Timeout | undefined;

/** Tracks the limit windows of the agent's provider while it runs in pi's interactive mode. */
export function trackUsage(pi: ExtensionAPI): void {
	let latest: ExtensionContext | undefined;
	const refresh = () => {
		if (latest) refreshSessionProvider(latest);
	};

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		latest = ctx;
		// After pi has drawn its first frame, since nothing waits on it.
		setTimeout(refresh, 500).unref();
		clearInterval(timer);
		timer = setInterval(refresh, STALE_MS);
		timer.unref();
	});

	pi.on("after_provider_response", (event, ctx) => {
		// A virtual model's request went to a model the response does not name yet, but its headers name the provider.
		const provider = isVirtualModel(ctx.model) ? providerOfHeaders(event.headers) : ctx.model?.provider;
		if (!provider) return;
		try {
			learnFromResponse(provider, event.status, event.headers);
		} catch (error) {
			log("usage", `could not record the limit windows of a response: ${(error as Error).message}`);
		}
	});

	pi.on("agent_settled", (_event, ctx) => {
		latest = ctx;
		refresh();
	});

	pi.on("model_select", (_event, ctx) => {
		latest = ctx;
		refresh();
	});

	pi.on("session_shutdown", (event) => {
		// Its context goes stale as pi replaces the session; the next session starts the refreshes again.
		latest = undefined;
		if (event.reason === "quit") clearInterval(timer);
	});
}

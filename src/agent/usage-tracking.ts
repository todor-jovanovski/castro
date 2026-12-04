// The agent's side of limit windows (the spec's "Usage"): it reads them from the headers of every provider response,
// and asks Anthropic's usage endpoint, as Claude Code's /usage does, when what all agents learned is a few minutes old,
// so the numbers are there before the first message and follow what you use elsewhere. Agents share what they learn in
// ~/.castro/usage/limit-windows, and at most one asks the endpoint at a time.
import { mkdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { thisBuild } from "../cli/version.ts";
import { log } from "../log.ts";
import { piRunsOffline } from "../offline.ts";
import {
	limitWindowsDir,
	mergeWindows,
	providerOfHeaders,
	readProviderLimits,
	windowsFromHeaders,
	writeProviderLimits,
} from "../usage/limit-windows.ts";
import { askUsageEndpoint, STALE_MS } from "../usage/usage-endpoint.ts";
import { isVirtualModel, limitsModel } from "./routed-model.ts";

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

/** Records the windows a response carried, over what was known of its provider. */
function learnFromResponse(provider: string, headers: Record<string, string>): void {
	const now = Date.now();
	const windows = windowsFromHeaders(headers, now);
	if (windows.length === 0) return;
	const known = readProviderLimits(provider, home);
	writeProviderLimits(
		{ ...known, provider, windows: mergeWindows(known?.windows ?? [], windows), updated: now, source: "response" },
		home,
	);
	notify();
}

/** Whether the agent's model is on a subscription login whose usage Castro can ask Anthropic for. */
function asksEndpoint(ctx: ExtensionContext): boolean {
	const model = limitsModel(ctx);
	return !!model && model.provider === "anthropic" && ctx.modelRegistry.isUsingOAuth(model) && !piRunsOffline();
}

let asking = false;

/** Asks Anthropic's usage endpoint when the shared numbers are stale and no agent asked lately. */
async function refreshFromEndpoint(ctx: ExtensionContext): Promise<void> {
	if (asking || !asksEndpoint(ctx)) return;
	asking = true;
	try {
		const learned = await askUsageEndpoint({
			home,
			token: () => ctx.modelRegistry.getApiKeyForProvider("anthropic"),
			userAgent: `castro/${thisBuild()}`,
		});
		if (learned) notify();
	} catch (error) {
		log("usage", `could not share what Anthropic's usage endpoint answered: ${(error as Error).message}`);
	} finally {
		asking = false;
	}
}

let timer: NodeJS.Timeout | undefined;

/** Tracks the limit windows of the agent's provider while it runs in pi's interactive mode. */
export function trackUsage(pi: ExtensionAPI): void {
	let latest: ExtensionContext | undefined;
	const refresh = () => {
		if (latest) void refreshFromEndpoint(latest);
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
			learnFromResponse(provider, event.headers);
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
		if (event.reason !== "quit") return;
		clearInterval(timer);
		latest = undefined;
	});
}

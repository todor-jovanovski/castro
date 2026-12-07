// /usage in the agent: the limit windows of every subscription you are logged in to, whatever the provider, over the
// agent's transcript, asked afresh from each provider's usage endpoint as it opens.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Paint, palette } from "../tui/palette.ts";
import { readProviderLimits } from "../usage/limit-windows.ts";
import { type AskOutcome, USAGE_ENDPOINTS } from "../usage/usage-endpoints.ts";
import { type UsageEntry, type UsageSource, UsageView, usageLines } from "../usage/usage-view.ts";
import { serviceOf } from "./accounts/known-accounts.ts";
import { showOwnOverlay } from "./own-overlays.ts";
import { limitsModel } from "./routed-model.ts";
import { isRefreshing, onLimitWindowsChange, refreshUsage, subscriptionProviders } from "./usage-tracking.ts";

/** How much of the terminal's height the view takes over the transcript. */
const HEIGHT_SHARE = 0.8;
/** How old the numbers of a subscription may be before the view asks its provider again. */
const VIEW_STALE_MS = 60_000;

function time(at: number): string {
	const date = new Date(at);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Why a subscription's numbers are missing or old, from what asking its provider came to. */
function noteOf(name: string, provider: string, outcome: AskOutcome | undefined): UsageEntry["note"] {
	const known = readProviderLimits(provider);
	if (!USAGE_ENDPOINTS[serviceOf(provider)]) {
		return known?.windows.length
			? { text: `From ${name}'s responses; Castro cannot ask ${name} for them.`, error: false }
			: { text: `Castro cannot ask ${name} for its usage; its responses tell none yet.`, error: false };
	}
	if (!outcome || outcome.learned) return undefined;
	switch (outcome.why) {
		case "refused":
		case "failed":
			return { text: outcome.error, error: true };
		case "quiet":
			return known?.quietUntil
				? { text: `${name} refused or failed lately; Castro asks again at ${time(known.quietUntil)}.`, error: false }
				: undefined;
		case "no login":
			return { text: `This login cannot ask ${name} for its usage.`, error: false };
		case "nothing":
			return { text: `${name} answered without any limit windows.`, error: false };
		default:
			return undefined;
	}
}

function nameOf(ctx: ExtensionContext, provider: string): string {
	return ctx.modelRegistry.getProviderDisplayName(provider);
}

/** The subscriptions you are logged in to, as the view shows them, asking their providers when told to. */
function agentUsageSource(ctx: ExtensionContext): UsageSource {
	const outcomes = new Map<string, AskOutcome>();
	const changed = new Set<() => void>();
	const tell = () => {
		for (const listener of changed) listener();
	};
	return {
		entries: () => {
			const current = limitsModel(ctx)?.provider;
			return subscriptionProviders(ctx).map((provider) => {
				const name = nameOf(ctx, provider);
				return {
					provider,
					name,
					limits: readProviderLimits(provider),
					refreshing: isRefreshing(provider),
					note: noteOf(name, provider, outcomes.get(provider)),
					current: provider === current,
				};
			});
		},
		refresh: (force) => {
			for (const provider of subscriptionProviders(ctx)) {
				const asked = refreshUsage(ctx, provider, force ? 0 : VIEW_STALE_MS);
				void asked.then((outcome) => {
					if (outcome.learned || outcome.why !== "fresh") outcomes.set(provider, outcome);
					tell();
				});
			}
			tell();
		},
		watch: (listener) => {
			changed.add(listener);
			const stop = onLimitWindowsChange(listener);
			return () => {
				changed.delete(listener);
				stop();
			};
		},
	};
}

export function usageCommand(pi: ExtensionAPI): void {
	pi.registerCommand("usage", {
		description: "The limit windows of every subscription you are logged in to, whatever the provider",
		handler: async (_args, ctx) => {
			const source = agentUsageSource(ctx);
			if (ctx.mode !== "tui") {
				await Promise.all(subscriptionProviders(ctx).map((provider) => refreshUsage(ctx, provider, VIEW_STALE_MS)));
				ctx.ui.notify(usageLines(source.entries(), Date.now()).join("\n"), "info");
				return;
			}
			await showOwnOverlay(() =>
				ctx.ui.custom<void>(
					(tui, theme, _keybindings, done) =>
						new UsageView({
							source,
							paint: () => new Paint(palette(theme.appearance), theme.getColorMode()),
							requestRender: () => tui.requestRender(),
							close: () => done(),
							height: () => Math.max(8, Math.floor(tui.terminal.rows * HEIGHT_SHARE)),
							framed: true,
						}),
					{ overlay: true, overlayOptions: { width: "80%", maxHeight: `${HEIGHT_SHARE * 100}%`, anchor: "center" } },
				),
			);
		},
	});
}

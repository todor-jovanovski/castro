// What the message box and the foot say of the session: its model and account, how full its context is, what it cost,
// and the limit windows of its subscription. They are drawn many times a second while something moves, so what they
// say is gathered a few times a second at most.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type LimitWindow, mainWindows, readProviderLimits, windowAt } from "../../usage/limit-windows.ts";
import { SUBSCRIPTION_KEY_SERVICES } from "../../usage/usage-endpoints.ts";
import { accountNameOf, serviceOf } from "../accounts/known-accounts.ts";
import { handoffLimit } from "../handoff.ts";
import { limitsModel, type Model, routedModel } from "../routed-model.ts";

/** How long what was gathered holds. */
const HOLDS_MS = 250;
/** The provider of the model pi has while there is none to use. */
const NO_PROVIDER = "unknown";

export interface ModelFacts {
	id: string;
	/** The session's account by its name, or the model's provider where several have models. */
	account?: string;
	/** Under a virtual model, the one that answered last. */
	routed?: string;
	thinking?: string;
	/** How full the context is, from 0 to 1, against the threshold it hands off at; null while pi cannot tell, as after
	 * a compaction, and left out where there is no model. */
	share?: number | null;
	/** Whether pi compacts the context itself as it fills up, which handoffs leave as a safety net while they are automatic. */
	isCompacted: boolean;
	/** Whether pi's experimental features are on. */
	isExperimental: boolean;
}

export interface SessionFacts {
	model?: ModelFacts;
	/** What the session cost, where its account pays for what it uses. */
	cost?: number;
	/** How large the context is and what the session took, in pi's signs, as ↑ for what was sent and R for what was
	 * read from the provider's cache. */
	tokens: string[];
	/** The limit windows of a subscription. */
	windows: LimitWindow[];
}

/**
 * Whether a model's requests count against a subscription, whose limit windows show: a subscription login, or Kimi
 * Coding's, which is a subscription behind an API key.
 */
function onSubscription(ctx: ExtensionContext, model: Model): boolean {
	if (SUBSCRIPTION_KEY_SERVICES.has(serviceOf(model.provider))) return true;
	return (
		ctx.modelRegistry.isUsingOAuth(model) &&
		ctx.modelRegistry.getProvider(model.provider)?.auth.oauth?.isSubscription === true
	);
}

interface Usage {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: { total?: number };
}

interface Totals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	/** How much of the latest request the provider's cache served, in percent, once caching is in play. */
	hitRate?: number;
}

/** The tokens and the cost of every request the session made, counted again only when the session grows. */
class SessionTotals {
	#key = "";
	#totals: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

	of(ctx: ExtensionContext): Totals {
		const manager = ctx.sessionManager;
		const entries = manager.getEntries();
		const key = `${manager.getSessionId()}:${entries.length}:${manager.getLeafId()}`;
		if (key === this.#key) return this.#totals;
		const totals: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
		for (const entry of entries) {
			const { usage } = (entry.type === "message" ? entry.message : entry) as { usage?: Usage };
			if (!usage) continue;
			const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost } = usage;
			totals.input += input;
			totals.output += output;
			totals.cacheRead += cacheRead;
			totals.cacheWrite += cacheWrite;
			totals.cost += cost?.total ?? 0;
			const sent = input + cacheRead + cacheWrite;
			if (entry.type === "message" && entry.message.role === "assistant" && sent > 0)
				totals.hitRate = (cacheRead / sent) * 100;
		}
		if (totals.cacheRead === 0 && totals.cacheWrite === 0) delete totals.hitRate;
		this.#key = key;
		this.#totals = totals;
		return totals;
	}
}

/** A count of tokens, as pi writes them: 950, 1.2k, 34k, 1.2M. */
export function tokensText(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
}

export class Facts {
	readonly #totals = new SessionTotals();
	#known: { facts: SessionFacts; at: number } | undefined;

	/** Gathers everything anew the next time, as something changed. */
	forget(): void {
		if (this.#known) this.#known.at = Number.NEGATIVE_INFINITY;
	}

	/** What was gathered last, for the time between two sessions, when there is none to ask. */
	get last(): SessionFacts | undefined {
		return this.#known?.facts;
	}

	of(pi: ExtensionAPI, ctx: ExtensionContext, providers: number): SessionFacts {
		const now = Date.now();
		if (this.#known && now - this.#known.at < HOLDS_MS) return this.#known.facts;
		const facts = this.#gathered(pi, ctx, providers, now);
		this.#known = { facts, at: now };
		return facts;
	}

	#gathered(pi: ExtensionAPI, ctx: ExtensionContext, providers: number, now: number): SessionFacts {
		// pi has a model that stands for none, as before you log in anywhere.
		const model = ctx.model?.provider === NO_PROVIDER ? undefined : ctx.model;
		const limited = limitsModel(ctx);
		const isSubscription = limited !== undefined && onSubscription(ctx, limited);
		const usage = ctx.getContextUsage();
		// While handoffs are automatic it measures against the threshold, so you see a handoff coming.
		const limit = usage && (handoffLimit(usage.contextWindow) ?? usage.contextWindow);
		const share = typeof usage?.tokens === "number" && limit ? usage.tokens / limit : null;
		const account = model && (accountNameOf(model.provider) ?? (providers > 1 ? model.provider : undefined));
		const routed = routedModel(ctx)?.id;
		const thinking = model?.reasoning ? pi.getThinkingLevel() : undefined;
		const { input, output, cacheRead, cacheWrite, hitRate, cost } = this.#totals.of(ctx);
		const took = [
			...(input ? [`↑${tokensText(input)}`] : []),
			...(output ? [`↓${tokensText(output)}`] : []),
			...(cacheRead ? [`R${tokensText(cacheRead)}`] : []),
			...(cacheWrite ? [`W${tokensText(cacheWrite)}`] : []),
			...(hitRate === undefined ? [] : [`CH${hitRate.toFixed(1)}%`]),
			// What it would have cost, where a subscription pays.
			...(isSubscription && cost > 0 ? [`$${cost.toFixed(2)} sub`] : []),
		].join(" ");
		const size =
			model && usage && limit && `${usage.tokens === null ? "?" : tokensText(usage.tokens)}/${tokensText(limit)}`;
		const windows = isSubscription && limited ? mainWindows(readProviderLimits(limited.provider)?.windows ?? []) : [];
		return {
			model: {
				id: model?.id ?? "no model",
				...(account ? { account } : {}),
				...(routed ? { routed } : {}),
				...(thinking ? { thinking: thinking === "off" ? "no thinking" : thinking } : {}),
				...(model ? { share } : {}),
				isCompacted: limit === usage?.contextWindow && pi.getSettings().compaction?.enabled !== false,
				isExperimental: process.env.PI_EXPERIMENTAL === "1",
			},
			...(cost > 0 && !isSubscription ? { cost } : {}),
			tokens: [...(size ? [size] : []), ...(took ? [took] : [])],
			windows: windows.map((window) => windowAt(window, now)),
		};
	}
}

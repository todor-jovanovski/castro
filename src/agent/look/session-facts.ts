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
	/** Whether pi's experimental features are on. */
	isExperimental: boolean;
}

export interface SessionFacts {
	model?: ModelFacts;
	/** What the session cost, where its account pays for what it uses. */
	cost?: number;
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

/** The cost of every request the session made, counted again only when the session grows. */
class SessionCost {
	#key = "";
	#cost = 0;

	of(ctx: ExtensionContext): number {
		const manager = ctx.sessionManager;
		const entries = manager.getEntries();
		const key = `${manager.getSessionId()}:${entries.length}:${manager.getLeafId()}`;
		if (key === this.#key) return this.#cost;
		this.#key = key;
		this.#cost = 0;
		for (const entry of entries) {
			const { usage } = (entry.type === "message" ? entry.message : entry) as { usage?: { cost?: { total?: number } } };
			this.#cost += usage?.cost?.total ?? 0;
		}
		return this.#cost;
	}
}

export class Facts {
	readonly #cost = new SessionCost();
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
		const cost = isSubscription ? 0 : this.#cost.of(ctx);
		const windows = isSubscription && limited ? mainWindows(readProviderLimits(limited.provider)?.windows ?? []) : [];
		return {
			model: {
				id: model?.id ?? "no model",
				...(account ? { account } : {}),
				...(routed ? { routed } : {}),
				...(thinking ? { thinking: thinking === "off" ? "no thinking" : thinking } : {}),
				...(model ? { share } : {}),
				isExperimental: process.env.PI_EXPERIMENTAL === "1",
			},
			...(cost > 0 ? { cost } : {}),
			windows: windows.map((window) => windowAt(window, now)),
		};
	}
}

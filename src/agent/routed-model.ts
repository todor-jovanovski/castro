// Virtual models (pi's docs/virtual-models.md): a session's model may be a catalog entry that routes each request to a
// physical model, whose provider's limits and subscription apply rather than the virtual model's.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type Model = NonNullable<ExtensionContext["model"]>;

/** pi's API id of virtual models, which no request ever reaches. */
const VIRTUAL_MODEL_API = "pi-virtual";

export function isVirtualModel(model: { api: string } | undefined): boolean {
	return model?.api === VIRTUAL_MODEL_API;
}

/**
 * The model that answered last, when the session's model is a virtual one, as pi's footer shows it: the latest response
 * of the session's branch that neither failed nor was stopped names it.
 */
export function routedModel(ctx: ExtensionContext): Model | undefined {
	if (!isVirtualModel(ctx.model)) return undefined;
	const branch = ctx.sessionManager.getBranch();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
		const { stopReason, provider, model: id } = entry.message;
		if (stopReason === "error" || stopReason === "aborted") continue;
		return ctx.modelRegistry.find(provider, id);
	}
	return undefined;
}

/** The model whose limits apply to the session: the one that answered last under a virtual model, or else its own. */
export function limitsModel(ctx: ExtensionContext): Model | undefined {
	return routedModel(ctx) ?? (isVirtualModel(ctx.model) ? undefined : ctx.model);
}

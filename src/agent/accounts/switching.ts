// Moving the session to the model you chose (the spec's "Providers and accounts"): one under the session's own account
// changes only the model, at once; one under another account moves the session there at once while the agent is idle,
// and as its turn ends while it runs. A session whose context is worth renewing hands off to a continued session on
// that account instead, since a switch loses the prompt cache and reading a large context again costs most.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { log } from "../../log.ts";
import { handOffToAccount, handoffUnderWay, switchHandsOff } from "../handoff.ts";
import type { Model } from "../routed-model.ts";
import { setModelOnceKnown } from "./set-model.ts";

interface Switch {
	model: Model;
	/** The account's name, as you see it. */
	account: string;
}

/** The switch waiting for the session's turn to end, which a later choice replaces. */
const shared: { pending?: Switch } = {};

function say(ctx: ExtensionContext, message: string, level: "info" | "warning" = "info"): void {
	log("accounts", message);
	if (ctx.hasUI) ctx.ui.notify(message, level);
}

/** Moves the session to a model under another account now, or hands off to one on it; says whether it did either. */
async function switchNow(pi: ExtensionAPI, ctx: ExtensionContext, wanted: Switch): Promise<boolean> {
	if (switchHandsOff(ctx)) return handOffToAccount(wanted.model, wanted.account);
	const moved = await setModelOnceKnown(pi, ctx.modelRegistry, wanted.model);
	if (!moved) say(ctx, `${wanted.account} could not take ${wanted.model.id}: it has no login here`, "warning");
	return true;
}

/** Moves the session to a model you chose, under the session's account or another. */
export async function chooseModel(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	model: Model,
	account: string,
): Promise<void> {
	if (handoffUnderWay()) {
		say(ctx, "This session is handing off; choose a model once the continued session starts");
		return;
	}
	const current = ctx.model;
	if (!current || current.provider === model.provider) {
		shared.pending = undefined;
		if (current?.id === model.id) return;
		if (!(await setModelOnceKnown(pi, ctx.modelRegistry, model))) {
			say(ctx, `${account} could not take ${model.id}: it has no login here`, "warning");
		}
		return;
	}
	const wanted = { model, account };
	if (!ctx.isIdle()) {
		shared.pending = wanted;
		say(ctx, `This session moves to ${account} as its turn ends`);
		return;
	}
	shared.pending = (await switchNow(pi, ctx, wanted)) ? undefined : wanted;
}

/** Takes the switch waiting for the turn to end, for the limit prompt, which answers it rather than this. */
export function takePendingSwitch(): { model: Model; account: string } | undefined {
	const pending = shared.pending;
	shared.pending = undefined;
	return pending;
}

/** Makes the switch waiting for the turn to end, once the session is idle with nothing open that holds a handoff. */
async function applyPending(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
	const wanted = shared.pending;
	if (!wanted || !ctx.isIdle() || handoffUnderWay()) return;
	const handsOff = switchHandsOff(ctx);
	if (!(await switchNow(pi, ctx, wanted))) return;
	if (shared.pending === wanted) shared.pending = undefined;
	if (!handsOff && ctx.model?.provider === wanted.model.provider)
		say(ctx, `This session goes on with ${wanted.account}`);
}

/** Makes a switch you chose during a turn as the turn ends. */
export function switchAtTurnEnd(pi: ExtensionAPI): void {
	const apply = (ctx: ExtensionContext) => {
		if (!shared.pending) return;
		// Once pi has settled, on a clean stack, as a handoff replaces the session.
		setImmediate(() =>
			applyPending(pi, ctx).catch((error: Error) => log("accounts", `switching failed: ${error.message}`)),
		);
	};
	pi.on("agent_settled", (_event, ctx) => apply(ctx));
	// A dialog open as the turn ended holds a handoff until it closes.
	pi.on("ui_prompt_end", (_event, ctx) => apply(ctx));
	pi.on("session_shutdown", () => {
		shared.pending = undefined;
	});
}

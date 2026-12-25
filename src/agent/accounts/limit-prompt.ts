// The limit prompt (the spec's "Providers and accounts"): when the session's account hits a limit, Castro opens the
// /model picker as the run settles, headed by what ran out and when it resets. A model you pick carries the work on:
// the session moves to it and a message saying so starts its next run, or past the size a switch hands off at, a
// continued session on the new account does, its handoff written by that account, since the spent one cannot answer.
// Esc leaves the session stopped. A model you chose while the run worked answers it without the picker. In every mode,
// the failed answer says what ran out in words pi does not retry, so pi does not ask a spent account again and again
// first; the provider's own words go to Castro's log. The picker waits on you once the run has settled, as /model's
// does, so a session that quits or is stopped meanwhile is never held up by it.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { carryOnPrompt } from "../../handoffs/handoff.ts";
import { CARRY_ON_MESSAGE } from "../../history/entries.ts";
import { log } from "../../log.ts";
import { type LimitHit, limitHit, limitText } from "../../usage/limit-hits.ts";
import { isLimited, readProviderLimits } from "../../usage/limit-windows.ts";
import { type CarryOnDetails, handOffAfterLimit, handoffUnderWay, switchHandsOff } from "../handoff.ts";
import { askWithComponent } from "../own-overlays.ts";
import type { Model } from "../routed-model.ts";
import { recordLimitHit } from "../usage-tracking.ts";
import type { AccountsRuntime } from "./accounts-extension.ts";
import { makeDefault, openModelPicker, rowsOf } from "./model-command.ts";
import type { ModelRow } from "./model-rows.ts";
import { setModelOnceKnown } from "./set-model.ts";
import { chooseModel, takePendingSwitch } from "./switching.ts";

/** A failed answer whose account hit a limit. */
interface Hit {
	/** When the failed answer was made, which tells it apart in the session. */
	timestamp: number;
	/** The provider that answered: the account's, or under a virtual model, the one its request went to. */
	provider: string;
	limit: LimitHit;
	/** What ran out and when it resets, as the failed answer says it. */
	text: string;
}

/** The model that carries the work on, and its account's name. */
interface Pick {
	model: Model;
	account: string;
	asDefault: boolean;
}

const shared: {
	/** The status and headers of the response to the request under way, which a failed answer is told by. */
	response?: { status: number; headers: Record<string, string> };
	hit?: Hit;
	/** Whether the picker is open, which a limit hit meanwhile does not open again. */
	asking: boolean;
} = { asking: false };

function say(ctx: ExtensionContext, message: string, level: "info" | "warning" = "info"): void {
	log("accounts", message);
	if (ctx.hasUI) ctx.ui.notify(message, level);
}

/** Whether the failed answer is still the session's last answer, which nothing has carried on from yet. */
function isLastAnswer(ctx: ExtensionContext, hit: Hit): boolean {
	const branch = ctx.sessionManager.getBranch();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
		return entry.message.stopReason === "error" && entry.message.timestamp === hit.timestamp;
	}
	return false;
}

/** Whether a row's model reached the limit: any of the spent account's, or only the model a limit binds. */
function isSpent(row: ModelRow<Model>, hit: Hit): boolean {
	return row.model.provider === hit.provider && (hit.limit.model === undefined || row.model.id === hit.limit.model);
}

/**
 * The row the picker opens on: the session's model on the next account that has not reached a limit, or else the first
 * such row.
 */
function firstRow(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	hit: Hit,
): { provider: string; id: string } | undefined {
	const now = Date.now();
	const usable = rowsOf(runtime, ctx).filter(
		(row) => !isSpent(row, hit) && !isLimited(readProviderLimits(row.model.provider), now),
	);
	return (usable.find((row) => row.model.id === ctx.model?.id) ?? usable[0])?.model;
}

/** Asks which model carries the work on; nothing when you close the picker. */
async function ask(runtime: AccountsRuntime, ctx: ExtensionContext, hit: Hit): Promise<Pick | undefined> {
	shared.asking = true;
	try {
		const picked = await askWithComponent(hit.text, () =>
			openModelPicker(runtime, ctx, {
				title: `${hit.text}. Pick a model to carry the work on with.`,
				initial: firstRow(runtime, ctx, hit),
				showAll: true,
				cancel: "leave the session stopped",
				spent: (row) => isSpent(row, hit),
				asking: hit.text,
			}),
		);
		return picked && { model: picked.row.model, account: picked.row.account.name, asDefault: picked.asDefault };
	} finally {
		shared.asking = false;
	}
}

/**
 * Moves the session to the model picked and carries the work on there: by a message that starts its next run, or past
 * the size a switch hands off at, through a continued session on the new account.
 */
async function carryOn(runtime: AccountsRuntime, ctx: ExtensionContext, hit: Hit, pick: Pick): Promise<void> {
	const { pi } = runtime;
	// A message you sent meanwhile started a run, which the move waits for, as a switch chosen during a turn does.
	if (!ctx.isIdle() || handoffUnderWay()) {
		await chooseModel(pi, ctx, pick.model, pick.account);
		return;
	}
	const handsOff = pick.model.provider !== hit.provider && switchHandsOff(ctx);
	const already = ctx.model?.provider === pick.model.provider && ctx.model.id === pick.model.id;
	if (!already && !(await setModelOnceKnown(pi, ctx.modelRegistry, pick.model))) {
		say(ctx, `${pick.account} could not take ${pick.model.id}: it has no login here`, "warning");
		return;
	}
	if (pick.asDefault) await makeDefault(runtime, ctx, pick.model);
	if (handsOff && handOffAfterLimit(hit.text, pick.account)) return;
	log("accounts", `carrying the work on with ${pick.model.id} on ${pick.account}`);
	pi.sendMessage<CarryOnDetails>(
		{
			customType: CARRY_ON_MESSAGE,
			content: carryOnPrompt(hit.text, pick.account, false),
			display: true,
			details: { limit: hit.text, account: pick.account },
		},
		{ triggerTurn: true },
	);
}

/** Answers a limit the session's account hit: with the model you chose during the run, or the one you pick now. */
async function answerLimit(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	hit: Hit,
	chosen: { model: Model; account: string } | undefined,
): Promise<void> {
	if (!chosen && (shared.asking || !ctx.isIdle() || !isLastAnswer(ctx, hit))) return;
	const pick = chosen ? { ...chosen, asDefault: false } : await ask(runtime, ctx, hit);
	if (!pick) {
		log("accounts", "the limit prompt was closed; the session stays stopped");
		return;
	}
	await carryOn(runtime, ctx, hit, pick);
}

/** Tells the limits accounts hit, and asks which model carries the work on as the run that hit one settles. */
export function limitPrompt(runtime: AccountsRuntime): void {
	const { pi } = runtime;

	// Each turn makes one request, a retry too, whose response comes before its answer ends.
	pi.on("turn_start", () => {
		shared.response = undefined;
	});

	pi.on("after_provider_response", (event) => {
		shared.response = { status: event.status, headers: event.headers };
	});

	pi.on("message_end", (event) => {
		const { message } = event;
		if (message.role !== "assistant") return undefined;
		const response = shared.response;
		shared.response = undefined;
		if (message.stopReason !== "error") return undefined;
		const now = Date.now();
		const limit = limitHit({ ...response, errorMessage: message.errorMessage ?? "", model: message.model, now });
		if (!limit) return undefined;
		const account = runtime.state.entry(message.provider)?.name ?? message.provider;
		const text = limitText(account, limit, now);
		log("accounts", `${text}; the provider said: ${message.errorMessage ?? "nothing"}`);
		recordLimitHit(message.provider, limit);
		shared.hit = { timestamp: message.timestamp, provider: message.provider, limit, text };
		return { message: { ...message, errorMessage: text } };
	});

	pi.on("agent_settled", (event, ctx) => {
		const hit = shared.hit;
		shared.hit = undefined;
		// A handoff's own turn says what ran out as it fails, and the session goes on as it was.
		if (!hit || event.aborted || ctx.mode !== "tui" || handoffUnderWay() || !isLastAnswer(ctx, hit)) return;
		// Taken now, before it moves the session itself once pi has settled.
		const chosen = takePendingSwitch();
		// Once pi has settled, on a clean stack, as a handoff replaces the session.
		setImmediate(() => {
			answerLimit(runtime, ctx, hit, chosen).catch((error: Error) =>
				say(ctx, `The limit prompt failed: ${error.message}`, "warning"),
			);
		});
	});

	pi.on("session_shutdown", () => {
		shared.response = undefined;
		shared.hit = undefined;
	});
}

// /model, pi's model key and the global shortcut to switch account (docs/phase-3-plan.md step 2): Castro's picker in place
// of pi's model selector, listing the models under each account the folder's list names. /model followed by a model's
// name chooses it without the picker when it names one exactly. Making a model the default records its service, as
// anthropic, rather than its account, since a new session takes the first account its folder's list names there.
import { type ExtensionContext, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { log } from "../../log.ts";
import { readProviderLimits } from "../../usage/limit-windows.ts";
import { editorHasFocus } from "../agent-tui.ts";
import { look } from "../look/look.ts";
import { sheetHeight, sheetPaint } from "../own-overlays.ts";
import type { Model } from "../routed-model.ts";
import { onLimitWindowsChange, refreshUsage } from "../usage-tracking.ts";
import type { AccountsRuntime } from "./accounts-extension.ts";
import { ModelPicker, type ModelPickerOptions, type PickedModel } from "./model-picker.ts";
import { cycledRow, exactRow, isScopedRow, type ModelRow, modelRows, type RowAccount } from "./model-rows.ts";
import { chooseModel } from "./switching.ts";

/** How old the limit windows of a listed subscription may be before the picker asks its provider again. */
const PICKER_STALE_MS = 60_000;

/** The default model Castro made in this runtime, which pi's settings, read as the runtime started, do not hold yet. */
let madeDefault: { provider: string; id: string } | undefined;

export function forgetMadeDefault(): void {
	madeDefault = undefined;
}

/** The model new sessions start on, as pi's settings name it. */
export function defaultModel(runtime: AccountsRuntime): { provider: string; id: string } | undefined {
	if (madeDefault) return madeDefault;
	const { defaultProvider, defaultModel: id } = runtime.pi.getSettings();
	return defaultProvider && id ? { provider: defaultProvider, id } : undefined;
}

function rowAccount(runtime: AccountsRuntime, ctx: ExtensionContext, provider: string): RowAccount {
	const { state } = runtime;
	const entry = state.entry(provider);
	const serviceId = entry?.provider ?? provider;
	const service = state.bases.get(serviceId)?.name ?? ctx.modelRegistry.getProviderDisplayName(serviceId);
	if (!entry) return { id: provider, name: ctx.modelRegistry.getProviderDisplayName(provider), serviceId, service };
	const order = state.inEffect().accounts.indexOf(entry.name);
	return {
		id: provider,
		name: entry.name,
		serviceId,
		service,
		kind: state.kindOf(entry),
		order: order === -1 ? undefined : order,
	};
}

/**
 * Every model under every usable account, as the picker lists them, the session's model first unless it is left out of
 * the order, as Ctrl+P's cycle needs an order that stays put as it moves.
 */
export function rowsOf(runtime: AccountsRuntime, ctx: ExtensionContext, sessionFirst = true): ModelRow<Model>[] {
	const wanted = defaultModel(runtime);
	return modelRows<Model>({
		models: ctx.modelRegistry.getAvailable(),
		account: (provider) => rowAccount(runtime, ctx, provider),
		current: sessionFirst ? ctx.model : undefined,
		defaultModel: wanted && { service: runtime.state.serviceOf(wanted.provider), id: wanted.id },
	});
}

/**
 * The models of an account the folder's list makes usable: all of its provider's, which pi lists as it registers the
 * account, rather than those pi has found a login for yet, which it checks in the background after a login.
 */
export function accountModels(ctx: ExtensionContext, id: string): Model[] {
	return ctx.modelRegistry.getAll().filter((model) => model.provider === id);
}

/**
 * The account a new session starts on with a model: the first the folder's list names at its service that offers it, or
 * else the model's own provider, where pi has found its login.
 */
export function startingAccount(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	model: { provider: string; id: string },
): string | undefined {
	const service = runtime.state.serviceOf(model.provider);
	const first = runtime.state
		.listedAt(service)
		.find((entry) => accountModels(ctx, entry.id).some((each) => each.id === model.id));
	if (first) return first.id;
	const available = ctx.modelRegistry.getAvailable();
	return available.some((each) => each.provider === model.provider && each.id === model.id)
		? model.provider
		: undefined;
}

/** Whether a row is the model and account a new session starts on. */
function isDefaultRow(runtime: AccountsRuntime, ctx: ExtensionContext, row: ModelRow<Model>): boolean {
	const wanted = defaultModel(runtime);
	if (!wanted || row.model.id !== wanted.id) return false;
	return row.model.provider === startingAccount(runtime, ctx, wanted);
}

/** Makes a model the default for new sessions, in pi's settings, by its service. */
export async function makeDefault(runtime: AccountsRuntime, ctx: ExtensionContext, model: Model): Promise<void> {
	const service = runtime.state.serviceOf(model.provider);
	const settings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: false });
	settings.setDefaultModelAndProvider(service, model.id);
	await settings.flush();
	const problems = settings.drainErrors();
	if (problems.length > 0) {
		const why = problems.map((problem) => problem.error.message).join("; ");
		log("accounts", `could not make ${service}/${model.id} the default: ${why}`);
		ctx.ui.notify(`Could not make ${model.id} the default model: ${why}`, "error");
		return;
	}
	madeDefault = { provider: service, id: model.id };
	const account = startingAccount(runtime, ctx, madeDefault);
	const on = account
		? `, on ${runtime.state.entry(account)?.name ?? account}, the first account ${runtime.listLabel()} names there`
		: "";
	ctx.ui.notify(`New sessions start on ${model.id}${on}`, "info");
}

async function choose(runtime: AccountsRuntime, ctx: ExtensionContext, picked: PickedModel): Promise<void> {
	const { row, asDefault } = picked;
	await chooseModel(runtime.pi, ctx, row.model, row.account.name);
	if (asDefault) await makeDefault(runtime, ctx, row.model);
}

/** How the picker opens beyond what it always shows, and what it asks, when it holds the session up until answered. */
export type PickerOptions = Pick<
	ModelPickerOptions,
	"search" | "initial" | "showAll" | "title" | "cancel" | "spent"
> & {
	asking?: string;
};

/** Opens the picker, and resolves with the model you picked, or nothing when you closed it. */
export async function openModelPicker(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	options: PickerOptions = {},
): Promise<PickedModel | undefined> {
	const { state } = runtime;
	// The listed subscriptions' numbers, as /usage asks for them, so the picker shows what is left of each.
	for (const entry of state.entries()) {
		if (state.isUsable(entry) && state.kindOf(entry) === "subscription")
			void refreshUsage(ctx, entry.id, PICKER_STALE_MS);
	}
	const { asking, ...shown } = options;
	return ctx.ui.custom<PickedModel | undefined>(
		(tui, _theme, keybindings, done) => {
			return new ModelPicker({
				...shown,
				paint: sheetPaint,
				keybindings,
				requestRender: () => tui.requestRender(),
				height: () => sheetHeight(tui.terminal.rows, 14),
				isStill: look().isStill,
				rows: () => rowsOf(runtime, ctx),
				scoped: scopedFilter(runtime, ctx),
				current: ctx.model,
				isDefault: (row) => isDefaultRow(runtime, ctx, row),
				limits: (provider) => readProviderLimits(provider),
				watchLimits: onLimitWindowsChange,
				refresh: async (signal) => {
					const result = await ctx.modelRegistry.refresh({ signal });
					if (result.aborted) throw new Error("aborted");
					const failed = [...result.errors.keys()];
					if (failed.length === 1) return `Could not refresh ${failed[0]}; showing cached models.`;
					if (failed.length > 1)
						return `Could not refresh ${failed.length} model catalogs (${failed.join(", ")}); showing cached models.`;
					return ctx.modelRegistry.getError();
				},
				hint: `Models of the accounts ${runtime.listLabel()} names: /login adds an account, /account edits the list`,
				done,
			});
		},
		asking ? { blocked: { kind: "question", message: asking } } : undefined,
	);
}

/** Whether a row is among the session's scoped models, or undefined while the session has none. */
function scopedFilter(runtime: AccountsRuntime, ctx: ExtensionContext): ((row: ModelRow) => boolean) | undefined {
	const scoped = ctx.scopedModels;
	if (scoped.length === 0) return undefined;
	return isScopedRow(
		scoped.map(({ model }) => model),
		(provider) => runtime.state.serviceOf(provider),
	);
}

/**
 * Ctrl+P and Shift+Ctrl+P in place of pi's cycle, which knows scoped models by pi's provider id and so finds none under
 * a numbered account, and would move the session to another account without the switch's rules: the next scoped
 * model, or with none scoped the next model, on the session's account where it offers it.
 */
export async function cycleModel(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	direction: "forward" | "backward",
): Promise<void> {
	const scoped = scopedFilter(runtime, ctx);
	const row = cycledRow(rowsOf(runtime, ctx, false), scoped ?? (() => true), ctx.model, direction);
	if (!row) {
		ctx.ui.notify(scoped ? "Only one model in scope" : "Only one model available", "info");
		return;
	}
	await chooseModel(runtime.pi, ctx, row.model, row.account.name);
}

/** Opens the picker, with what you typed after /model as its search, and moves the session to what you pick. */
export async function pickModel(runtime: AccountsRuntime, ctx: ExtensionContext, search?: string): Promise<void> {
	const picked = await openModelPicker(runtime, ctx, { search });
	if (picked) await choose(runtime, ctx, picked);
}

/** /model: the picker, or with a model's exact name, that model at once. */
export async function modelCommand(runtime: AccountsRuntime, ctx: ExtensionContext, args: string): Promise<void> {
	if (args) {
		const row = exactRow(rowsOf(runtime, ctx), args);
		if (row) {
			await choose(runtime, ctx, { row, asDefault: false });
			return;
		}
	}
	await pickModel(runtime, ctx, args || undefined);
}

/** Opens the picker for a global shortcut, when your keys go to the message editor; says why not otherwise. */
export function pickModelFromShortcut(runtime: AccountsRuntime, ctx: ExtensionContext): string | undefined {
	if (ctx.mode !== "tui") return "It runs without a terminal interface";
	if (!editorHasFocus()) return "It has a dialog open; answer it first";
	void pickModel(runtime, ctx).catch((error: Error) => {
		log("accounts", `the model picker failed: ${error.message}`);
		ctx.ui.notify(`The model picker failed: ${error.message}`, "error");
	});
	return undefined;
}

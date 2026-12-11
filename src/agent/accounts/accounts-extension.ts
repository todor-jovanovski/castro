// Per-project accounts in the agent (ADR-0009, ADR-0024, docs/phase-3-plan.md steps 1 to 3): the accounts' providers,
// which make pi offer only the accounts the project's list names, the session's account kept to that list, Castro's
// /login, /logout, /account and /model, and the limit prompt. pi skips extension commands named like its own, and matches /login, /logout and
// /model as the message editor submits them, so Castro takes those over in the editor's submit itself, and pi's model
// key in the terminal's input, before the editor sees it.
import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Editor, getKeybindings, matchesKey } from "@earendil-works/pi-tui";
import { log } from "../../log.ts";
import { settingsFile } from "../../settings.ts";
import { agentTui, editorHasFocus } from "../agent-tui.ts";
import { startedWithModel } from "../restart.ts";
import { isVirtualModel, type Model } from "../routed-model.ts";
import { accountCommand, loginCommand, logoutCommand } from "./account-commands.ts";
import { type AccountEntry, AccountsState } from "./accounts-state.ts";
import { setKnownAccounts } from "./known-accounts.ts";
import { limitPrompt } from "./limit-prompt.ts";
import {
	accountModels,
	cycleModel,
	defaultModel,
	forgetMadeDefault,
	modelCommand,
	pickModel,
	pickModelFromShortcut,
	startingAccount,
} from "./model-command.ts";
import { setModelOnceKnown } from "./set-model.ts";
import { switchAtTurnEnd } from "./switching.ts";

/** What the commands need of the agent's accounts. */
export interface AccountsRuntime {
	pi: ExtensionAPI;
	state: AccountsState;
	/** Reads the accounts again after a change, registers what changed, and keeps the session to its list. */
	sync(ctx: ExtensionContext): Promise<void>;
	/** How the list the project uses is called, as "~/projects/work's list" or "the default list". */
	listLabel(): string;
}

/** The commands Castro takes from pi's message editor and keys, answered by the session that runs. */
const taken: {
	submit?: (ctx: ExtensionContext, command: string, args: string) => void;
	ctx?: ExtensionContext;
	/** Opens the model picker for a global shortcut; says why it could not. */
	pick?: () => string | undefined;
} = {};
const wrapped = new WeakMap<Editor, (text: string) => void>();
/** The keys this agent said no list names, which it says once. */
const told = new Set<string>();

/** The command a message takes from pi, with what follows it. */
function takenCommand(text: string): { command: string; args: string } | undefined {
	const command = /^\/(login|logout|model)(?:\s+(.*))?$/s.exec(text.trim());
	return command?.[1] ? { command: command[1], args: command[2]?.trim() ?? "" } : undefined;
}

/** Opens the running session's model picker, as the global shortcut to switch account asks; says why it could not. */
export function pickModelInThisAgent(): string | undefined {
	return taken.pick ? taken.pick() : "It is between sessions; try again";
}

/**
 * Makes the editor's submit hand /login, /logout and /model to Castro, and everything else to pi as before, which also
 * takes them as autocomplete completes them; says whether your keys go to such an editor.
 */
/** Which way pi's keys to cycle models go, when the input is one of them. */
function cycleDirection(keys: ReturnType<typeof getKeybindings>, data: string): "forward" | "backward" | undefined {
	if (keys.matches(data, "app.model.cycleForward")) return "forward";
	if (keys.matches(data, "app.model.cycleBackward")) return "backward";
	return undefined;
}

function takeOverSubmit(editor: Editor | undefined): boolean {
	if (!editor) return false;
	if (wrapped.get(editor) === editor.onSubmit) return true;
	const original = editor.onSubmit;
	const submit = (text: string) => {
		const taking = takenCommand(text);
		if (taking && taken.submit && taken.ctx) {
			taken.submit(taken.ctx, taking.command, taking.args);
			return;
		}
		original?.(text);
	};
	editor.onSubmit = submit;
	wrapped.set(editor, submit);
	return true;
}

function lastModelChange(ctx: ExtensionContext): { provider: string; modelId: string } | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type === "model_change") return { provider: entry.provider, modelId: entry.modelId };
	}
	return undefined;
}

function hasMessages(ctx: ExtensionContext): boolean {
	return ctx.sessionManager.getBranch().some((entry) => entry.type === "message");
}

export async function accountsExtension(pi: ExtensionAPI): Promise<void> {
	const state = new AccountsState(homedir(), getAgentDir());
	// pi loads extensions before it says which folder the session is in; the agent's own folder until it does. Logins
	// are adopted only as the session starts, when every provider, and so every login's, is known.
	state.setFolder(process.cwd());
	state.reread();
	await state.findKeys();
	state.register(pi);
	setKnownAccounts(state.known());

	const listLabel = () => {
		const folder = state.inEffect().folder;
		return folder ? `${folder}'s list` : "the default list";
	};

	/**
	 * The model a session takes on an account: the one it had, else your default model, else the account's first. Of all
	 * its models, which pi lists as it registers the account, rather than those pi has found a login for yet, which it
	 * checks in the background after a login; pi checks the login as the session moves.
	 */
	const modelOn = (ctx: ExtensionContext, entry: AccountEntry, modelId: string | undefined): Model | undefined => {
		const available = accountModels(ctx, entry.id);
		const preferred = [modelId, pi.getSettings().defaultModel];
		for (const id of preferred) {
			const model = id === undefined ? undefined : available.find((candidate) => candidate.id === id);
			if (model) return model;
		}
		return available[0];
	};

	const accountName = (id: string) => state.entry(id)?.name ?? id;

	/**
	 * Keeps the session on an account the project's list names (the plan's step 2 rules). A new session starts on the
	 * first account the list names at its model's service, unless castro was started with --model, whose account it
	 * keeps where it can; any other keeps its account while the list names it. A question it asks is not waited on as
	 * the session starts, which would hold up pi's start until you answer.
	 */
	const settle = async (ctx: ExtensionContext, starting: boolean, isNew = false): Promise<void> => {
		const model = ctx.model;
		if (model && isVirtualModel(model)) return;
		if (isNew && !hasMessages(ctx) && !startedWithModel()) {
			// The default model, which pi gives a new session where its provider was there as pi started it.
			const wanted = defaultModel(runtime) ?? (model && { provider: model.provider, id: model.id });
			const account = wanted && startingAccount(runtime, ctx, wanted);
			const next = account && wanted && ctx.modelRegistry.find(account, wanted.id);
			if (next) {
				if (next.provider !== model?.provider || next.id !== model?.id)
					await setModelOnceKnown(pi, ctx.modelRegistry, next);
				return;
			}
		}
		const usable = state.usableIds();
		// pi restores a session on another model when the one it records was not there yet, as when its account's
		// provider came only with the session's start; as the session starts, the one it records is the one it wants,
		// unless castro was started with --model, which pi gives the session instead.
		const recorded = starting && !startedWithModel() ? lastModelChange(ctx) : undefined;
		const wanted = recorded ?? (model ? { provider: model.provider, modelId: model.id } : undefined);
		const found = wanted && usable.has(wanted.provider) && ctx.modelRegistry.find(wanted.provider, wanted.modelId);
		if (found) {
			if (found.provider !== model?.provider || found.id !== model?.id) {
				await setModelOnceKnown(pi, ctx.modelRegistry, found);
			}
			return;
		}
		const fromProvider = wanted?.provider;
		const modelId = wanted?.modelId;
		const listed = state.inEffect().accounts;
		const candidates = listed.flatMap((name) =>
			state.entries().filter((entry) => entry.name === name && usable.has(entry.id)),
		);
		const say = (message: string, level: "info" | "warning" = "info") => {
			log("accounts", message);
			if (ctx.hasUI) ctx.ui.notify(message, level);
		};
		if (candidates.length === 0) {
			if (!fromProvider) return;
			say(
				state.listsReadable
					? `No account ${listLabel()} names is logged in, so this session has no model: /login adds one, /account lists one`
					: `${settingsFile()} cannot be read, so Castro uses no account until it is fixed`,
				"warning",
			);
			return;
		}
		const service = fromProvider ? state.serviceOf(fromProvider) : undefined;
		const atService = candidates.find((entry) => entry.provider === service);
		const moveTo = async (entry: AccountEntry, why: string | undefined) => {
			const next = modelOn(ctx, entry, modelId);
			if (!next) return;
			if (await setModelOnceKnown(pi, ctx.modelRegistry, next)) {
				if (why) say(why);
			} else {
				say(`${entry.name} could not take ${next.id}: it has no login here`, "warning");
			}
		};
		// A new session's model is pi's default, which you did not choose, so it moves without a word.
		const from = fromProvider && hasMessages(ctx) ? accountName(fromProvider) : undefined;
		if (atService) {
			await moveTo(
				atService,
				from ? `${listLabel()} does not name ${from}, so this session uses ${atService.name}` : undefined,
			);
			return;
		}
		const first = candidates[0];
		if (!first) return;
		if (!hasMessages(ctx) || !ctx.hasUI) {
			await moveTo(
				first,
				from ? `${listLabel()} does not name ${from}, so this session uses ${first.name}` : undefined,
			);
			return;
		}
		const labels = candidates.map(
			(entry) => `${entry.name} (${state.bases.get(entry.provider)?.name ?? entry.provider})`,
		);
		const ask = async () => {
			const chosen = await ctx.ui.select(
				`${listLabel()} does not name ${from ?? "this session's account"}. Which account does this session go on with?`,
				labels,
			);
			const entry = chosen === undefined ? undefined : candidates[labels.indexOf(chosen)];
			if (entry) await moveTo(entry, undefined);
		};
		if (!starting) return ask();
		void ask().catch((error: Error) => log("accounts", `asking for the session's account failed: ${error.message}`));
	};

	/** Says once which keys the environment holds that no list names, so a key set on purpose does not go unnoticed. */
	const tellUnlistedKeys = (ctx: ExtensionContext) => {
		if (!ctx.hasUI || !state.listsReadable) return;
		const all = [...state.lists.default, ...state.lists.folders.flatMap((list) => list.accounts)];
		for (const key of state.keys) {
			if (all.includes(key.name) || told.has(key.name)) continue;
			told.add(key.name);
			ctx.ui.notify(
				`${key.name}, a key Castro found, is in no account list, so no agent uses it: /account lists it`,
				"info",
			);
		}
	};

	const runtime: AccountsRuntime = {
		pi,
		state,
		listLabel,
		sync: async (ctx) => {
			state.reread();
			await state.adoptLogins();
			if (state.register(pi)) await ctx.modelRegistry.refresh({ allowNetwork: false });
			setKnownAccounts(state.known());
			await settle(ctx, false);
		},
	};

	pi.on("session_start", async (event, ctx) => {
		// Taken over first, so a /login you send while the session still starts is Castro's, which waits for it.
		let markReady = () => {};
		const ready = new Promise<void>((resolve) => {
			markReady = resolve;
		});
		forgetMadeDefault();
		const commands: Record<string, (commandCtx: ExtensionContext, args: string) => Promise<void>> = {
			login: (commandCtx, args) => loginCommand(runtime, commandCtx, args),
			logout: (commandCtx) => logoutCommand(runtime, commandCtx),
			model: (commandCtx, args) => modelCommand(runtime, commandCtx, args),
		};
		const run = (name: string, work: () => Promise<void>) => {
			ready.then(work).catch((error: Error) => {
				log("accounts", `/${name} failed: ${error.message}`);
				ctx.ui.notify(`/${name} failed: ${error.message}`, "error");
			});
		};
		taken.ctx = ctx;
		taken.submit = (commandCtx, command, args) => {
			const handler = commands[command];
			if (handler) run(command, () => handler(commandCtx, args));
		};
		taken.pick = () => pickModelFromShortcut(runtime, ctx);
		if (ctx.mode === "tui") {
			takeOverSubmit(editorHasFocus());
			ctx.ui.onTerminalInput((data) => {
				const editor = editorHasFocus();
				takeOverSubmit(editor);
				// Before the agent's interface tells which component has your keys, as the session still starts, the keys
				// are taken as the message editor's.
				const atEditor = editor !== undefined || agentTui() === undefined;
				const keys = getKeybindings();
				if (atEditor && keys.matches(data, "app.model.select")) {
					run("model", () => pickModel(runtime, ctx));
					return { consume: true };
				}
				const direction = atEditor ? cycleDirection(keys, data) : undefined;
				if (direction) {
					run("model", () => cycleModel(runtime, ctx, direction));
					return { consume: true };
				}
				if (editor || !atEditor || !matchesKey(data, "enter")) return undefined;
				const taking = takenCommand(ctx.ui.getEditorText());
				if (!taking || !taken.submit) return undefined;
				ctx.ui.setEditorText("");
				taken.submit(ctx, taking.command, taking.args);
				return { consume: true };
			});
		}
		try {
			state.setFolder(ctx.cwd);
			state.capture(ctx);
			state.reread();
			await state.findKeys();
			await state.adoptLogins();
			state.register(pi);
			await ctx.modelRegistry.refresh({ allowNetwork: false });
			setKnownAccounts(state.known());
		} finally {
			markReady();
		}
		// A session reloaded, resumed or forked keeps the model it has, which you may have chosen.
		const isNew = event.reason === "startup" || event.reason === "new";
		await settle(ctx, true, isNew).catch((error: Error) =>
			log("accounts", `settling the session's account failed: ${error.message}`),
		);
		tellUnlistedKeys(ctx);
	});

	switchAtTurnEnd(pi);
	limitPrompt(runtime);

	pi.on("session_shutdown", (event) => {
		if (taken.ctx && taken.submit) {
			taken.ctx = undefined;
			taken.submit = undefined;
			taken.pick = undefined;
		}
		// The next load captures pi's providers again, which must be pi's own then.
		if (event.reason === "reload") state.unregisterAll(pi);
	});

	pi.registerCommand("account", {
		description: "Your accounts: rename them, log out, and edit the list of accounts this folder uses",
		handler: async (_args, ctx) => accountCommand(runtime, ctx),
	});
}

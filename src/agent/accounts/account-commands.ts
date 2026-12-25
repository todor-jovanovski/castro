// /login, /logout and /account (the spec's "Providers and accounts"). /login asks which provider, then, where you have
// an account there, whether to log in to it again or add another; it logs in with pi's own dialog, names a new account
// after what the provider says of it, and asks which list it goes in. A login to an account you have already renews
// that account instead, whichever you chose, since the browser signs in to whichever account it is signed in to.
// /account shows every account, with its provider, its kind and the lists that name it, where you rename one, log it
// out, and edit the list this folder uses.
import { homedir } from "node:os";
import type { Credential, Provider, ProviderAuthInteraction } from "@earendil-works/pi-ai";
import { type ExtensionContext, OAuthSelectorComponent } from "@earendil-works/pi-coding-agent";
import { Spacer, Text } from "@earendil-works/pi-tui";
import { removeCredential, storeCredential, storedCredential } from "../../accounts/credentials.ts";
import {
	folderKey,
	folderPath,
	foldersAround,
	listAccounts,
	listsNaming,
	renamedInLists,
	withList,
	withoutInLists,
} from "../../accounts/lists.ts";
import {
	freeName,
	type LoginAccount,
	nameIsFree,
	newAccountId,
	withAccountsLock,
	writeRegistry,
} from "../../accounts/registry.ts";
import { thisBuild } from "../../cli/version.ts";
import { log } from "../../log.ts";
import type { AccountsRuntime } from "./accounts-extension.ts";
import type { AccountEntry } from "./accounts-state.ts";
import { loginInDialog } from "./login-dialog.ts";
import { type LoginFacts, loginFacts, suggestedName } from "./names.ts";

/** Said under the providers, where you have an account, since pi's picker reads as configuring a provider's one login. */
const LOGIN_HINT = "Where you have an account, you choose next whether to log in to it again or add another.";

type LoginOption = ConstructorParameters<typeof OAuthSelectorComponent>[1][number];
type AuthType = LoginOption["authType"];

function serviceName(runtime: AccountsRuntime, provider: string): string {
	return runtime.state.bases.get(provider)?.name ?? provider;
}

/** What kind of account it is, as /account shows it. */
function kindOf(runtime: AccountsRuntime, entry: AccountEntry): string {
	if (entry.source === "key") return entry.name.startsWith("models.json") ? "key from models.json" : "key you set";
	if (entry.credential === "api_key") return "API key";
	if (entry.credential === "oauth") {
		return runtime.state.bases.get(entry.provider)?.auth.oauth?.isSubscription ? "subscription" : "login";
	}
	return "logged out";
}

/** The logins and keys you can log in with, one row per provider and kind, as pi's /login lists them. */
function loginOptions(runtime: AccountsRuntime): LoginOption[] {
	const options: LoginOption[] = [];
	const entries = runtime.state.entries();
	const services = [...runtime.state.bases].sort(([, a], [, b]) => a.name.localeCompare(b.name));
	for (const [id, base] of services) {
		const status = (type: AuthType): LoginOption["status"] => {
			const named = entries.filter((entry) => entry.provider === id && entry.credential === type);
			return named.length > 0
				? { kind: "configured", type, source: named.map((entry) => entry.name).join(", ") }
				: undefined;
		};
		const oauth = base.auth.oauth;
		if (oauth) {
			options.push({
				id,
				name: base.name,
				authType: "oauth",
				method: oauth,
				status: status("oauth"),
				subscription: oauth.isSubscription === true,
			});
		}
		if (base.auth.apiKey?.login) {
			options.push({ id, name: base.name, authType: "api_key", method: base.auth.apiKey, status: status("api_key") });
		}
	}
	return options;
}

/** The provider and kind of login you choose: at once when what you typed after /login names only one. */
async function chooseLogin(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	typed: string,
): Promise<{ provider: string; authType: AuthType } | undefined> {
	const options = loginOptions(runtime);
	const wanted = typed.toLowerCase();
	const named = options.filter((option) => option.id.toLowerCase() === wanted || option.name.toLowerCase() === wanted);
	const only = named.length === 1 ? named[0] : undefined;
	if (only) return { provider: only.id, authType: only.authType };
	return ctx.ui.custom<{ provider: string; authType: AuthType } | undefined>((tui, theme, _keybindings, done) => {
		const selector = new OAuthSelectorComponent(
			"login",
			options,
			(provider, authType) => done({ provider, authType }),
			() => done(undefined),
			typed || undefined,
			tui,
		);
		// Above the picker's bottom border, its last part.
		if (options.some((option) => option.status)) {
			selector.children.splice(-1, 0, new Text(theme.fg("muted", LOGIN_HINT), 1, 0), new Spacer(1));
		}
		return selector;
	});
}

/** The lists a new account can join, as /login offers them, and none. */
async function chooseList(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	name: string,
): Promise<{ folder: string | undefined } | undefined> {
	const { state } = runtime;
	const home = state.home;
	const listOf = (path: string) => state.lists.folders.find((list) => folderPath(list.folder, home) === path);
	const inEffect = state.inEffect();
	const around = foldersAround(state.checkout, home);
	const nearest = inEffect.folder === undefined ? undefined : folderPath(inEffect.folder, home);
	const folders = nearest ? [nearest, ...around.filter((path) => path !== nearest)] : around;
	const names = (accounts: string[]) => (accounts.length > 0 ? accounts.join(", ") : "empty");
	const choices: { label: string; folder: string | undefined }[] = folders.map((path) => {
		const list = listOf(path);
		return list
			? { label: `${list.folder}: its list, ${names(list.accounts)}`, folder: list.folder }
			: { label: `${folderKey(path, home)}: a new list, with only ${name}`, folder: folderKey(path, home) };
	});
	choices.push({ label: `The default list: ${names(state.lists.default)}`, folder: undefined });
	const none = "None for now: /account adds it to a list later";
	const chosen = await ctx.ui.select(`Which account list does ${name} go in?`, [
		...choices.map((choice) => choice.label),
		none,
	]);
	const choice = choices.find((candidate) => candidate.label === chosen);
	return choice ? { folder: choice.folder } : undefined;
}

/** Changes the lists, as they are on disk now, under the accounts' lock. */
async function changeLists(
	runtime: AccountsRuntime,
	change: (lists: AccountsRuntime["state"]["lists"]) => AccountsRuntime["state"]["lists"],
): Promise<void> {
	const { state } = runtime;
	await withAccountsLock(() => {
		state.reread();
		if (!state.listsReadable) throw new Error("~/.castro/config.toml cannot be read; fix it first");
		state.writeLists(change(state.lists));
	}, state.home);
}

/** Adds an account at the end of a list: a folder's, or the default one. */
function addToList(runtime: AccountsRuntime, folder: string | undefined, name: string): Promise<void> {
	return changeLists(runtime, (lists) => {
		const accounts = listAccounts(lists, folder);
		return accounts.includes(name) ? lists : withList(lists, folder, [...accounts, name]);
	});
}

function loginRunner(
	runtime: AccountsRuntime,
	base: Provider,
	authType: AuthType,
): (interaction: ProviderAuthInteraction) => Promise<Credential> {
	return async (interaction) => {
		if (authType === "oauth") {
			const oauth = base.auth.oauth;
			if (!oauth) throw new Error(`${base.name} has no subscription login`);
			const deviceId = runtime.pi.getSettings().deviceId;
			return oauth.login(interaction, deviceId ? { getDeviceId: () => deviceId } : undefined);
		}
		const login = base.auth.apiKey?.login;
		if (!login) throw new Error(`${base.name} takes no API key here`);
		return login(interaction);
	};
}

/** Asks a new account's name, with the suggested one taken on a bare Enter. */
async function askName(runtime: AccountsRuntime, ctx: ExtensionContext, entry: { id: string; name: string }) {
	for (;;) {
		const typed = await ctx.ui.input(`Name this account, or Enter for ${entry.name}`, entry.name);
		const name = typed?.trim();
		if (!name || name === entry.name) return entry.name;
		if (await renameAccount(runtime, ctx, entry, name)) return name;
	}
}

/** Renames a login, and every list that names it; says whether it did. */
async function renameAccount(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	entry: { id: string; name: string },
	name: string,
): Promise<boolean> {
	const { state } = runtime;
	const renamed = await withAccountsLock(() => {
		state.reread();
		if (
			!nameIsFree(
				name,
				state.entries().map((other) => other.name),
				entry.name,
			)
		)
			return false;
		state.registry = {
			...state.registry,
			accounts: state.registry.accounts.map((account) => (account.id === entry.id ? { ...account, name } : account)),
		};
		writeRegistry(state.registry, state.home);
		if (state.listsReadable) state.writeLists(renamedInLists(state.lists, entry.name, name));
		return true;
	}, state.home);
	if (!renamed) ctx.ui.notify(`Another account is called ${name} already`, "warning");
	else log("accounts", `renamed ${entry.id} from ${entry.name} to ${name}`);
	return renamed;
}

/** /login: logs in to a provider, again to an account you have there, or to another one. */
export async function loginCommand(runtime: AccountsRuntime, ctx: ExtensionContext, typed: string): Promise<void> {
	const { state } = runtime;
	// /login work-claude, or /login anthropic-2: again to that account; /login anthropic names the provider.
	const wanted = typed.toLowerCase();
	const named = state
		.entries()
		.find((entry) => entry.source === "login" && (entry.id === typed || entry.name.toLowerCase() === wanted));
	const namedBase = named && state.bases.get(named.provider);
	const namesProvider = [...state.bases].some(
		([id, base]) => id.toLowerCase() === wanted || base.name.toLowerCase() === wanted,
	);
	if (named && namedBase && !namesProvider) {
		const authType: AuthType = named.credential === "api_key" || !namedBase.auth.oauth ? "api_key" : "oauth";
		await logIn(runtime, ctx, namedBase, authType, named);
		return;
	}
	const chosen = await chooseLogin(runtime, ctx, typed);
	if (!chosen) return;
	const base = state.bases.get(chosen.provider);
	if (!base) return;
	const logins = state.registry.accounts.filter((account) => account.provider === chosen.provider);
	let again: { id: string; name: string } | undefined;
	if (logins.length > 0) {
		const another = `Add another ${base.name} account`;
		const labels = [...logins.map((account) => `Log in to ${account.name} again`), another];
		const choice = await ctx.ui.select(
			`You have ${logins.length === 1 ? "an account" : "accounts"} at ${base.name}`,
			labels,
		);
		if (choice === undefined) return;
		again = choice === another ? undefined : logins[labels.indexOf(choice)];
	}
	await logIn(runtime, ctx, base, chosen.authType, again);
}

function userAgent(): string {
	return `castro/${thisBuild()}`;
}

/** What tells a login's account apart: a key by itself, and a subscription login by what its provider says of it. */
function identityOf(credential: Credential, facts: LoginFacts): string | undefined {
	if (credential.type === "api_key") return credential.key ? `key:${credential.key}` : undefined;
	return facts.identity;
}

/** The identity the registry keeps of a login: a subscription login's, never a key's, which is the key itself. */
function keptIdentity(credential: Credential, facts: LoginFacts): string | undefined {
	return credential.type === "oauth" ? facts.identity : undefined;
}

function withIdentity(account: LoginAccount, identity: string | undefined): LoginAccount {
	const { identity: _was, ...rest } = account;
	return identity ? { ...rest, identity } : rest;
}

/** Keeps what was learned of which account logins are, by id, or that it is unknown, under the accounts' lock. */
async function recordIdentities(
	runtime: AccountsRuntime,
	identities: ReadonlyMap<string, string | undefined>,
): Promise<void> {
	const { state } = runtime;
	await withAccountsLock(() => {
		state.reread();
		const accounts = state.registry.accounts.map((account) =>
			identities.has(account.id) ? withIdentity(account, identities.get(account.id)) : account,
		);
		if (accounts.every((account, index) => account.identity === state.registry.accounts[index]?.identity)) return;
		state.registry = { ...state.registry, accounts };
		writeRegistry(state.registry, state.home);
	}, state.home);
}

/**
 * Which account each of your logins at a provider is: a key by itself, and a subscription login as its provider said
 * when you logged in, or, for one from before Castro asked, as it says now while the stored token is still good, which
 * is kept, since an expired token cannot be asked.
 */
async function knownIdentities(runtime: AccountsRuntime, provider: string): Promise<Map<string, string>> {
	const { state } = runtime;
	const known = new Map<string, string>();
	const learned = new Map<string, string>();
	const logins = state.registry.accounts.filter((account) => account.provider === provider);
	await Promise.all(
		logins.map(async (account) => {
			const stored = storedCredential(state.agentDir, account.id);
			if (!stored) return;
			let identity = stored.type === "api_key" ? identityOf(stored, {}) : account.identity;
			if (!identity && stored.type === "oauth" && stored.expires > Date.now()) {
				identity = (await loginFacts(provider, stored, userAgent())).identity;
				if (identity) learned.set(account.id, identity);
			}
			if (identity) known.set(account.id, identity);
		}),
	);
	if (learned.size > 0) await recordIdentities(runtime, learned);
	return known;
}

/** Where a login goes: to an account you have, which it is, the one you logged in to again, or a new account. */
export type LoginPlace = { renew: LoginAccount } | { again: true } | { ask: true } | { add: true };

/**
 * Places a login by which account it is: an account you have renews, whichever you chose, and a subscription login to
 * another account than the one you logged in to again is asked about; a key that differs is that account's new key.
 * A login, or an account, whose identity is unknown is taken to be what you chose.
 */
export function placeLogin(
	logins: readonly LoginAccount[],
	known: ReadonlyMap<string, string>,
	login: { kind: Credential["type"]; identity: string | undefined },
	again: { id: string } | undefined,
): LoginPlace {
	const same = login.identity ? logins.find((account) => known.get(account.id) === login.identity) : undefined;
	if (same && same.id !== again?.id) return { renew: same };
	if (!again) return { add: true };
	const was = known.get(again.id);
	if (login.kind === "oauth" && was && login.identity && was !== login.identity) return { ask: true };
	return { again: true };
}

/** Stores a new login of an account you have, and which account it says it is. */
async function renew(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	account: { id: string },
	credential: Credential,
	facts: LoginFacts,
): Promise<void> {
	storeCredential(runtime.state.agentDir, account.id, credential);
	await recordIdentities(runtime, new Map([[account.id, keptIdentity(credential, facts)]]));
	log("accounts", `logged in to ${account.id} again`);
	await runtime.sync(ctx);
}

/**
 * Logs in to an account: again to one you have, or to a new one, which is named and given a list. Which account it is
 * comes from the login, not from what you chose: a login to an account you have renews that one, and one to another
 * account than the one you logged in to again asks whether it is a new account.
 */
async function logIn(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	base: Provider,
	authType: AuthType,
	again: { id: string; name: string } | undefined,
): Promise<void> {
	const { state } = runtime;
	const title = again ? `Log in to ${again.name} again` : `Log in to ${base.name}`;
	const outcome = await loginInDialog(ctx, base.name, title, loginRunner(runtime, base, authType));
	if ("cancelled" in outcome) return;
	if ("error" in outcome) {
		ctx.ui.notify(`Logging in to ${base.name} failed: ${outcome.error}`, "error");
		return;
	}
	const { credential } = outcome;
	const facts = await loginFacts(base.id, credential, userAgent());
	const identity = identityOf(credential, facts);
	const known = identity ? await knownIdentities(runtime, base.id) : new Map<string, string>();
	const logins = state.registry.accounts.filter((account) => account.provider === base.id);
	const place = placeLogin(logins, known, { kind: credential.type, identity }, again);
	if ("renew" in place) {
		const same = place.renew;
		await renew(runtime, ctx, same, credential, facts);
		const who = facts.email ? ` (${facts.email})` : "";
		const what = credential.type === "oauth" ? "login" : "key";
		const told = again
			? `That ${what} is ${same.name}'s${who}, not ${again.name}'s: ${same.name} is logged in again, and ${again.name} is as it was`
			: credential.type === "oauth"
				? `That login is ${same.name}${who}, which you have already: it is logged in again, and no account is added. To add another, sign the browser in to it before /login`
				: `That key is ${same.name}'s, which you have already: no account is added`;
		ctx.ui.notify(told, "warning");
		return;
	}
	if (again && "ask" in place) {
		const add = `Add it as another ${base.name} account`;
		const choice = await ctx.ui.select(`This login is ${facts.email ?? "another account"}, not ${again.name}'s`, [
			add,
			`Make it ${again.name}'s login`,
		]);
		if (choice === undefined) {
			ctx.ui.notify(`${again.name} is as it was`, "info");
			return;
		}
		if (choice === add) {
			await addAccount(runtime, ctx, base, credential, facts);
			return;
		}
	}
	if (again) {
		await renew(runtime, ctx, again, credential, facts);
		ctx.ui.notify(`Logged in to ${again.name} again`, "info");
		return;
	}
	await addAccount(runtime, ctx, base, credential, facts);
}

/** Adds a login as a new account at its provider, named and put in the list you choose. */
async function addAccount(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	base: Provider,
	credential: Credential,
	facts: LoginFacts,
): Promise<void> {
	const { state } = runtime;
	const account = await withAccountsLock(() => {
		state.reread();
		const taken = new Set([
			...state.stored.keys(),
			...state.keys.map((key) => key.id),
			...[...state.bases.keys()].filter((id) => id !== base.id),
		]);
		const id = newAccountId(base.id, state.registry, taken);
		const name = freeName(
			suggestedName(base.id, facts),
			state.entries().map((entry) => entry.name),
		);
		const added = withIdentity({ id, provider: base.id, name }, keptIdentity(credential, facts));
		state.registry = { ...state.registry, accounts: [...state.registry.accounts, added] };
		writeRegistry(state.registry, state.home);
		storeCredential(state.agentDir, id, credential);
		return added;
	}, state.home);
	log("accounts", `logged in to a new ${base.id} account, ${account.id}`);
	const name = await askName(runtime, ctx, account);
	const list = await chooseList(runtime, ctx, name);
	if (list) await addToList(runtime, list.folder, name);
	await runtime.sync(ctx);
	const where = list ? (list.folder ? `${list.folder}'s list` : "the default list") : "no list yet";
	ctx.ui.notify(`Logged in to ${name}, in ${where}`, "info");
}

/** Logs out of a login: its credential goes, its id is never given again, and no list names it any more. */
async function logOut(runtime: AccountsRuntime, ctx: ExtensionContext, entry: AccountEntry): Promise<void> {
	const sure = await ctx.ui.confirm(
		`Log out of ${entry.name}?`,
		"Its login is removed from this computer, and no account list names it any more.",
	);
	if (!sure) return;
	const { state } = runtime;
	await withAccountsLock(() => {
		state.reread();
		removeCredential(state.agentDir, entry.id);
		state.registry = {
			accounts: state.registry.accounts.filter((account) => account.id !== entry.id),
			retired: [...new Set([...state.registry.retired, entry.id])],
		};
		writeRegistry(state.registry, state.home);
		if (state.listsReadable) state.writeLists(withoutInLists(state.lists, entry.name));
	}, state.home);
	log("accounts", `logged out of ${entry.id}`);
	await runtime.sync(ctx);
	ctx.ui.notify(`Logged out of ${entry.name}`, "info");
}

/** /logout: logs out of one of your logins. */
export async function logoutCommand(runtime: AccountsRuntime, ctx: ExtensionContext): Promise<void> {
	const logins = runtime.state.entries().filter((entry) => entry.source === "login");
	if (logins.length === 0) {
		ctx.ui.notify(
			"You are logged in to no account; keys from the environment or models.json stay where they are set",
			"info",
		);
		return;
	}
	const labels = logins.map((entry) => `${entry.name} (${serviceName(runtime, entry.provider)})`);
	const chosen = await ctx.ui.select("Log out of which account?", labels);
	const entry = chosen === undefined ? undefined : logins[labels.indexOf(chosen)];
	if (entry) await logOut(runtime, ctx, entry);
}

/** One account as /account shows it: its name, provider, kind and the lists that name it. */
function accountRow(runtime: AccountsRuntime, entries: AccountEntry[]): string {
	const [first] = entries;
	if (!first) return "";
	const providers = [...new Set(entries.map((entry) => serviceName(runtime, entry.provider)))].join(", ");
	const lists = listsNaming(runtime.state.lists, first.name);
	const listed = lists.length > 0 ? `in ${lists.join(", ")}` : "in no list";
	return `${first.name}: ${providers}, ${kindOf(runtime, first)}, ${listed}`;
}

/** What you can do with an account in /account. */
async function accountActions(runtime: AccountsRuntime, ctx: ExtensionContext, entry: AccountEntry): Promise<void> {
	const { state } = runtime;
	const inEffect = state.inEffect();
	const position = inEffect.accounts.indexOf(entry.name);
	const list = runtime.listLabel();
	const actions: [string, () => Promise<void>][] = [];
	const move = (by: number) =>
		changeLists(runtime, (lists) => {
			const accounts = [...listAccounts(lists, inEffect.folder)];
			const from = accounts.indexOf(entry.name);
			if (from === -1) return lists;
			accounts.splice(from, 1);
			accounts.splice(Math.max(0, Math.min(accounts.length, from + by)), 0, entry.name);
			return withList(lists, inEffect.folder, accounts);
		});
	if (position === -1) actions.push([`Add to ${list}`, () => addToList(runtime, inEffect.folder, entry.name)]);
	else {
		actions.push([
			`Remove from ${list}`,
			() =>
				changeLists(runtime, (lists) =>
					withList(
						lists,
						inEffect.folder,
						listAccounts(lists, inEffect.folder).filter((name) => name !== entry.name),
					),
				),
		]);
		if (position > 0) actions.push([`Move up in ${list}`, () => move(-1)]);
		if (position < inEffect.accounts.length - 1) actions.push([`Move down in ${list}`, () => move(1)]);
	}
	if (entry.source === "login") {
		const base = state.bases.get(entry.provider);
		actions.push([
			"Rename",
			async () => {
				const typed = await ctx.ui.input(`New name for ${entry.name}`, entry.name);
				const name = typed?.trim();
				if (name && name !== entry.name) await renameAccount(runtime, ctx, entry, name);
			},
		]);
		if (base) {
			const authType: AuthType = entry.credential === "api_key" || !base.auth.oauth ? "api_key" : "oauth";
			actions.push(["Log in again", () => logIn(runtime, ctx, base, authType, entry)]);
		}
		actions.push(["Log out", () => logOut(runtime, ctx, entry)]);
	}
	const chosen = await ctx.ui.select(
		`${entry.name}: ${kindOf(runtime, entry)}`,
		actions.map(([label]) => label),
	);
	const action = actions.find(([label]) => label === chosen)?.[1];
	if (!action) return;
	await action();
	await runtime.sync(ctx);
}

/** /account: every account, and what you can do with each, until you close it. */
export async function accountCommand(runtime: AccountsRuntime, ctx: ExtensionContext): Promise<void> {
	if (!ctx.hasUI) return;
	const { state } = runtime;
	for (;;) {
		state.reread();
		const byName = new Map<string, AccountEntry[]>();
		for (const entry of state.entries()) byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
		if (byName.size === 0) {
			ctx.ui.notify("You have no account yet: /login adds one", "info");
			return;
		}
		const groups = [...byName.values()];
		const rows = groups.map((entries) => accountRow(runtime, entries));
		const uses = state.inEffect().accounts;
		const chosen = await ctx.ui.select(
			`Accounts. ${state.checkout === homedir() ? "Your home folder" : folderKey(state.checkout, state.home)} uses ${runtime.listLabel()}: ${uses.length > 0 ? uses.join(", ") : "no account"}`,
			rows,
		);
		const group = chosen === undefined ? undefined : groups[rows.indexOf(chosen)];
		const entry = group?.[0];
		if (!entry) return;
		await accountActions(runtime, ctx, entry);
	}
}

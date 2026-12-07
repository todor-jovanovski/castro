// The accounts of one agent's runtime (ADR-0009, ADR-0024): which accounts there are, which the project's account list
// makes usable, and the providers that make pi offer only those. pi builds a runtime for each session it starts, and
// loads Castro again into it, so each has its own.
//
// As pi loads Castro, the accounts' providers are registered on pi's own providers as pi-ai builds them, so a session
// recorded on one is restored. As the session starts, Castro takes pi's providers as the runtime composed them, with
// models.json and the catalog pi fetches, builds the accounts' providers on those, and locks pi's own provider for a
// service where its login is not listed, or where it would fall back to a key from the environment.

import { readFileSync } from "node:fs";
import { type AuthCheck, defaultProviderAuthContext, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type CredentialKind, storedKinds } from "../../accounts/credentials.ts";
import { type ListInEffect, listInEffect, listsOf } from "../../accounts/lists.ts";
import { type AccountLists, withAccountLists } from "../../accounts/lists-file.ts";
import { freeName, type Registry, readRegistry, withAccountsLock, writeRegistry } from "../../accounts/registry.ts";
import { writeFileAtomically } from "../../atomic-write.ts";
import { folderOnly, workspaceOf } from "../../editor/workspace.ts";
import { log } from "../../log.ts";
import { ensureSettingsFile, readSettings, settingsFile } from "../../settings.ts";
import { SUBSCRIPTION_KEY_SERVICES } from "../../usage/usage-endpoints.ts";
import { accountProvider, lockedProvider } from "./account-providers.ts";
import type { KnownAccount } from "./known-accounts.ts";
import type { AccountKind } from "./model-rows.ts";
import { keyAccountName } from "./names.ts";

/** One provider id an account is: a login's only one, or one of those a key is read by. */
export interface AccountEntry {
	/** pi's id of the provider the account is, which sessions record. */
	id: string;
	/** The service it is at, as anthropic. */
	provider: string;
	name: string;
	source: "login" | "key";
	/** A login's kind, as stored, or undefined when it has none, as after pi's own /logout. */
	credential?: CredentialKind;
	/** Where a key comes from, as pi labels it: an environment variable's name, or "configured API key". */
	label?: string;
}

type OtherRegistration = { config?: unknown; native?: Provider };

/** How long finding a key may take for one provider, as one read from a file. */
const KEY_CHECK_MS = 2_000;

const BUILTIN = new Map(builtinProviders().map((provider) => [provider.id, provider]));

/** The service a stored login's id is at: anthropic-2's is anthropic, as is anthropic's own. */
export function serviceOfLoginId(id: string, known: (id: string) => boolean): string {
	const numbered = /^(.+)-(\d+)$/.exec(id);
	return numbered?.[1] && !known(id) && known(numbered[1]) ? numbered[1] : id;
}

/** The id of the key a built-in provider finds in the environment, as an account of its own. */
export function keyId(provider: string): string {
	return `${provider}-env`;
}

/** The key a provider finds without a stored login, if any; a provider that takes too long to tell finds none. */
async function findKey(provider: Provider): Promise<AuthCheck | undefined> {
	const apiKey = provider.auth.apiKey;
	if (!apiKey) return undefined;
	const signal = AbortSignal.timeout(KEY_CHECK_MS);
	const input = { ctx: defaultProviderAuthContext(), credential: undefined, signal };
	const check = async (): Promise<AuthCheck | undefined> => {
		if (apiKey.check) return apiKey.check(input);
		const resolved = await apiKey.resolve(input);
		return resolved ? { type: "api_key", source: resolved.source } : undefined;
	};
	const timedOut = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined)));
	try {
		return await Promise.race([check(), timedOut]);
	} catch {
		return undefined;
	}
}

export class AccountsState {
	readonly home: string;
	readonly agentDir: string;
	checkout = "";
	registry: Registry = { accounts: [], retired: [] };
	lists: AccountLists = { default: [], folders: [] };
	/** Whether config.toml could be read; when not, no account is usable, as which are listed is unknown. */
	listsReadable = true;
	stored = new Map<string, CredentialKind>();
	keys: AccountEntry[] = [];
	/** pi's provider for each service, as pi-ai builds it until the session starts, then as the runtime composed it. */
	bases = new Map<string, Provider>(BUILTIN);
	/** Whether the bases are the runtime's own, taken as the session started. */
	captured = false;
	/** Other extensions' registrations of providers Castro locked, restored as Castro unlocks them. */
	readonly others = new Map<string, OtherRegistration>();
	/** What Castro registered under each id, to register again only what changed. */
	readonly registered = new Map<string, string>();
	readonly locked = new Set<string>();

	constructor(home: string, agentDir: string) {
		this.home = home;
		this.agentDir = agentDir;
	}

	/** Whether an id is a service: a provider pi has, rather than an account Castro made. */
	isService(id: string): boolean {
		return this.bases.has(id);
	}

	/** Every account, logins first, as pi's ids of their providers. */
	entries(): AccountEntry[] {
		const logins = this.registry.accounts.map(
			(account): AccountEntry => ({
				id: account.id,
				provider: account.provider,
				name: account.name,
				source: "login",
				credential: this.stored.get(account.id),
			}),
		);
		return [...logins, ...this.keys];
	}

	entry(id: string): AccountEntry | undefined {
		return this.entries().find((entry) => entry.id === id);
	}

	/** The service an id is at: an account's provider, or the id itself. */
	serviceOf(id: string): string {
		return this.entry(id)?.provider ?? id;
	}

	inEffect(): ListInEffect {
		return listInEffect(this.lists, this.checkout, this.home);
	}

	isUsable(entry: AccountEntry): boolean {
		if (!this.listsReadable || !this.inEffect().accounts.includes(entry.name)) return false;
		return entry.source === "key" || entry.credential !== undefined;
	}

	/** The usable accounts at a service, in the order the folder's list names them. */
	listedAt(service: string): AccountEntry[] {
		const usable = this.entries().filter((entry) => entry.provider === service && this.isUsable(entry));
		return this.inEffect().accounts.flatMap((name) => usable.filter((entry) => entry.name === name));
	}

	/** What kind of account it is: a subscription, a login of another kind, or an API key. */
	kindOf(entry: AccountEntry): AccountKind {
		if (entry.credential === "oauth") {
			return this.bases.get(entry.provider)?.auth.oauth?.isSubscription ? "subscription" : "login";
		}
		return SUBSCRIPTION_KEY_SERVICES.has(entry.provider) ? "subscription" : "API key";
	}

	/** Every account with what the agent's other parts show of it. */
	known(): KnownAccount[] {
		return this.entries().map((entry) => ({
			...entry,
			kind: this.kindOf(entry),
			usable: this.isUsable(entry),
			serviceName: this.bases.get(entry.provider)?.name ?? entry.provider,
		}));
	}

	usableIds(): Set<string> {
		return new Set(
			this.entries()
				.filter((entry) => this.isUsable(entry))
				.map((entry) => entry.id),
		);
	}

	/** Reads the registry, the lists and the stored logins again, as after a change. */
	reread(): void {
		this.registry = readRegistry(this.home) ?? { accounts: [], retired: [] };
		const read = readSettings(this.home);
		this.listsReadable = !read.unreadable;
		this.lists = listsOf(read.settings.accounts);
		this.stored = storedKinds(this.agentDir);
	}

	/** The project's main checkout, whose list the agent uses. */
	setFolder(cwd: string): void {
		try {
			this.checkout = workspaceOf(cwd, this.home).mainCheckout;
		} catch {
			this.checkout = folderOnly(cwd, this.home).mainCheckout;
		}
	}

	/** Finds the keys pi's providers find without a stored login, each an account named after where it comes from. */
	async findKeys(): Promise<void> {
		const found = await Promise.all(
			[...this.bases].map(async ([provider, base]) => {
				// A stored login owns pi's own provider, which never reads a key then (pi's rule), unless it is a built-in
				// one, whose key Castro gives an id of its own.
				const builtin = BUILTIN.has(provider);
				if (!builtin && this.stored.has(provider)) return undefined;
				const key = await findKey(base);
				if (!key) return undefined;
				const entry: AccountEntry = {
					id: builtin ? keyId(provider) : provider,
					provider,
					name: keyAccountName(provider, key.source),
					source: "key",
					label: key.source,
				};
				return entry;
			}),
		);
		this.keys = found.filter((entry): entry is AccountEntry => entry !== undefined);
	}

	/**
	 * Brings the registry up to date with the logins pi stores: before lists existed, every login and key becomes an
	 * account in the default list; after, a login Castro did not make, as one castro import brought, joins the default
	 * list as you had it before lists existed. It needs every provider known, as the session's start makes them, to tell
	 * which a login is at. Nothing is adopted while config.toml cannot be read, as the lists cannot be written then.
	 */
	async adoptLogins(): Promise<void> {
		if (!this.listsReadable || !this.captured) return;
		const exists = readRegistry(this.home) !== undefined;
		const known = (id: string) => this.isService(id);
		const unknown = () =>
			[...this.stored.keys()].filter(
				(id) =>
					!this.registry.accounts.some((account) => account.id === id) &&
					!this.registry.retired.includes(id) &&
					!this.keys.some((key) => key.id === id),
			);
		if (exists && unknown().length === 0) return;
		await withAccountsLock(() => {
			this.reread();
			if (!this.listsReadable) return;
			const first = readRegistry(this.home) === undefined;
			const adopted = unknown();
			if (!first && adopted.length === 0) return;
			const names = this.entries().map((entry) => entry.name);
			const added = adopted.map((id) => {
				const name = freeName(id, names);
				names.push(name);
				return { id, provider: serviceOfLoginId(id, known), name };
			});
			this.registry = { ...this.registry, accounts: [...this.registry.accounts, ...added] };
			writeRegistry(this.registry, this.home);
			const listed = [...added.map((account) => account.name), ...(first ? this.keys.map((key) => key.name) : [])];
			this.addToDefaultList([...new Set(listed)]);
			log(
				"accounts",
				first
					? `account lists start with ${listed.length} accounts in the default list`
					: `adopted ${added.map((account) => account.id).join(", ")} into the default account list`,
				this.home,
			);
		}, this.home);
		this.reread();
	}

	/** Adds accounts at the end of the default list, writing the list when it was never written. */
	private addToDefaultList(names: string[]): void {
		if (!this.listsReadable) return;
		const missing = names.filter((name) => !this.lists.default.includes(name));
		const settings = readSettings(this.home).settings.accounts;
		if (missing.length === 0 && settings.default !== undefined) return;
		this.writeLists({ ...this.lists, default: [...this.lists.default, ...missing] });
	}

	/** Writes the lists into config.toml, keeping the rest of it as it is. */
	writeLists(lists: AccountLists): void {
		ensureSettingsFile(this.home);
		const file = settingsFile(this.home);
		writeFileAtomically(file, withAccountLists(readFileSync(file, "utf8"), lists));
		this.lists = lists;
	}

	/** Takes pi's providers as the runtime composed them, before Castro locks any. */
	capture(ctx: ExtensionContext): void {
		const ids = new Set([
			...BUILTIN.keys(),
			...ctx.modelRegistry.getAll().map((model) => model.provider),
			...ctx.modelRegistry.getRegisteredProviderIds(),
		]);
		const bases = new Map<string, Provider>();
		for (const id of ids) {
			if (this.registered.has(id)) continue;
			const provider = ctx.modelRegistry.getProvider(id);
			if (provider) bases.set(id, provider);
			this.others.set(id, {
				config: ctx.modelRegistry.getRegisteredProviderConfig(id),
				native: ctx.modelRegistry.getRegisteredNativeProvider(id),
			});
		}
		this.bases = bases;
		this.captured = true;
	}

	/**
	 * Registers the accounts' providers, and once the bases are the runtime's, locks or unlocks pi's own; says whether it
	 * changed anything, after which pi's model list needs a refresh.
	 */
	register(pi: ExtensionAPI): boolean {
		let changed = false;
		const wanted = new Set<string>();
		for (const entry of this.entries()) {
			if (entry.id === entry.provider) continue;
			const base = this.bases.get(entry.provider);
			if (!base) continue;
			wanted.add(entry.id);
			const usable = this.isUsable(entry);
			const signature = JSON.stringify([entry.name, entry.source, usable, this.captured]);
			if (this.registered.get(entry.id) === signature) continue;
			pi.registerProvider(
				accountProvider({
					id: entry.id,
					service: entry.provider,
					name: `${base.name} (${entry.name})`,
					kind: entry.source,
					usable,
					base,
				}),
			);
			this.registered.set(entry.id, signature);
			changed = true;
		}
		for (const id of [...this.registered.keys()]) {
			if (wanted.has(id) || this.locked.has(id)) continue;
			pi.unregisterProvider(id);
			this.registered.delete(id);
			changed = true;
		}
		if (this.captured) changed = this.lockServices(pi) || changed;
		return changed;
	}

	/** Whether pi's own provider for a service would resolve anything that is not a listed account. */
	private shouldLock(service: string): boolean {
		const own = this.entries().find((entry) => entry.id === service);
		if (own && this.isUsable(own)) return false;
		return this.stored.has(service) || this.keys.some((key) => key.provider === service);
	}

	private lockServices(pi: ExtensionAPI): boolean {
		let changed = false;
		for (const [service, base] of this.bases) {
			const lock = this.shouldLock(service);
			if (lock === this.locked.has(service)) continue;
			changed = true;
			if (lock) {
				pi.registerProvider(lockedProvider(base));
				this.locked.add(service);
				continue;
			}
			this.unlock(pi, service);
		}
		return changed;
	}

	/** Gives a service back its own provider, with any other extension's registration of it. */
	private unlock(pi: ExtensionAPI, service: string): void {
		pi.unregisterProvider(service);
		this.locked.delete(service);
		const other = this.others.get(service);
		if (other?.native) pi.registerProvider(other.native);
		else if (other?.config)
			pi.registerProvider(service, other.config as Parameters<ExtensionAPI["registerProvider"]>[1]);
	}

	/** Takes back everything Castro registered, as pi reloads its extensions into the same runtime. */
	unregisterAll(pi: ExtensionAPI): void {
		for (const service of [...this.locked]) this.unlock(pi, service);
		for (const id of this.registered.keys()) pi.unregisterProvider(id);
		this.registered.clear();
	}
}

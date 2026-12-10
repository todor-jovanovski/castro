// The accounts Castro manages (ADR-0024), in ~/.castro/accounts.json: each login's id, which never changes and which
// sessions record as their model's provider, the provider it logs in to, and the name you chose, which the account
// lists use, and for a subscription login, which account at the provider it is, so logging in to it a second time
// renews it rather than adding it again. A login's credential lives in pi's auth.json under its id. Ids of accounts you
// logged out of are retired, never given again, since old sessions name them. Keys from the environment or models.json
// are accounts too, which Castro finds afresh in each process rather than keeps here.
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { lock } from "proper-lockfile";
import { writeFileAtomically } from "../atomic-write.ts";

export interface LoginAccount {
	/** pi's id of the provider the account is: the provider's own for its first login, as anthropic, else anthropic-2. */
	id: string;
	/** The provider it logs in to, as anthropic. */
	provider: string;
	name: string;
	/**
	 * Which of the provider's accounts a subscription login is, as its provider said at login (LoginFacts), unknown
	 * for one Castro could not ask about yet; a key is told by the key itself, which is never kept here.
	 */
	identity?: string;
}

export interface Registry {
	accounts: LoginAccount[];
	/** Ids of accounts you logged out of, which are never given again. */
	retired: string[];
}

const RETRY_MS = 50;
const WAIT_MS = 10_000;

export function registryFile(home: string = homedir()): string {
	return join(home, ".castro", "accounts.json");
}

function loginAccount(value: unknown): LoginAccount | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { id, provider, name, identity } = value as Record<string, unknown>;
	if (typeof id !== "string" || typeof provider !== "string" || typeof name !== "string" || !id || !name) {
		return undefined;
	}
	return typeof identity === "string" && identity ? { id, provider, name, identity } : { id, provider, name };
}

/** The registry, or undefined before Castro first wrote it, as before account lists existed. */
export function readRegistry(home: string = homedir()): Registry | undefined {
	let text: string;
	try {
		text = readFileSync(registryFile(home), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	const value = JSON.parse(text) as Partial<Record<keyof Registry, unknown>>;
	return {
		accounts: Array.isArray(value.accounts)
			? value.accounts.map(loginAccount).filter((account) => account !== undefined)
			: [],
		retired: Array.isArray(value.retired) ? value.retired.filter((id) => typeof id === "string") : [],
	};
}

export function writeRegistry(registry: Registry, home: string = homedir()): void {
	writeFileAtomically(registryFile(home), `${JSON.stringify(registry, null, "\t")}\n`);
}

/**
 * Runs fn holding the lock every change to the accounts is made under, the registry's and the lists' in config.toml
 * alike, since several agents may log in, adopt a login or edit a list at once.
 */
export async function withAccountsLock<T>(fn: () => T | Promise<T>, home: string = homedir()): Promise<T> {
	const file = registryFile(home);
	mkdirSync(dirname(file), { recursive: true });
	let release: () => Promise<void>;
	try {
		release = await lock(file, {
			lockfilePath: `${file}.lock`,
			realpath: false,
			stale: 10_000,
			retries: { retries: WAIT_MS / RETRY_MS, minTimeout: RETRY_MS, maxTimeout: RETRY_MS },
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOCKED")
			throw new Error(`Another agent has held the lock of ${file} for over ${WAIT_MS / 1000} s; try again`);
		throw error;
	}
	try {
		return await fn();
	} finally {
		await release().catch(() => undefined);
	}
}

/** The id a new login at a provider takes: the provider's own while no account ever had it, else the next number. */
export function newAccountId(provider: string, registry: Registry, taken: ReadonlySet<string>): string {
	const used = (id: string) =>
		taken.has(id) || registry.retired.includes(id) || registry.accounts.some((account) => account.id === id);
	if (!used(provider)) return provider;
	for (let number = 2; ; number++) {
		const id = `${provider}-${number}`;
		if (!used(id)) return id;
	}
}

/** Whether a name is free for an account, ignoring case, so lists never mean two accounts by one name. */
export function nameIsFree(name: string, names: Iterable<string>, except?: string): boolean {
	const wanted = name.trim().toLowerCase();
	for (const taken of names) {
		if (taken === except) continue;
		if (taken.toLowerCase() === wanted) return false;
	}
	return true;
}

/** A name not taken yet: the one given, or it with a number after it. */
export function freeName(name: string, names: Iterable<string>): string {
	const all = [...names];
	if (nameIsFree(name, all)) return name;
	for (let number = 2; ; number++) {
		const numbered = `${name}-${number}`;
		if (nameIsFree(numbered, all)) return numbered;
	}
}

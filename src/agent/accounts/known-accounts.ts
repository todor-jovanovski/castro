// What the agent's other parts need to know of the accounts of the session that runs: the service an account's provider
// is at, for its usage endpoint, and the account's name, kind and whether the folder's list names it, to show.
import type { AccountEntry } from "./accounts-state.ts";
import type { AccountKind } from "./model-rows.ts";

export interface KnownAccount extends AccountEntry {
	kind: AccountKind;
	/** Whether the folder's list names it, with a login or key to use. */
	usable: boolean;
	/** The service's name, as Anthropic. */
	serviceName: string;
}

let entries: readonly KnownAccount[] = [];

export function setKnownAccounts(known: readonly KnownAccount[]): void {
	entries = known;
}

export function knownAccounts(): readonly KnownAccount[] {
	return entries;
}

/** The service a provider id is at: an account's provider, as anthropic for anthropic-2, or the id itself. */
export function serviceOf(id: string): string {
	return entries.find((entry) => entry.id === id)?.provider ?? id;
}

/** The name of the account a provider id is, or undefined for one that is no account. */
export function accountNameOf(id: string): string | undefined {
	return entries.find((entry) => entry.id === id)?.name;
}

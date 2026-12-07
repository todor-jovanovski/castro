// What the agent's other parts need to know of the accounts of the session that runs: the service an account's provider
// is at, for its usage endpoint, and the account's name, to show.
import type { AccountEntry } from "./accounts-state.ts";

let entries: readonly AccountEntry[] = [];

export function setKnownAccounts(known: readonly AccountEntry[]): void {
	entries = known;
}

/** The service a provider id is at: an account's provider, as anthropic for anthropic-2, or the id itself. */
export function serviceOf(id: string): string {
	return entries.find((entry) => entry.id === id)?.provider ?? id;
}

/** The name of the account a provider id is, or undefined for one that is no account. */
export function accountNameOf(id: string): string | undefined {
	return entries.find((entry) => entry.id === id)?.name;
}

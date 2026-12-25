// The rows of the /model picker (the spec's "Providers and accounts"): a row for each model under each account the
// folder's list names, the same model on each account one under the other, so the session's model on another account is
// one key down from the session's own. The session's model comes first, then the default model, then the rest by
// service.
import { fuzzyFilter } from "@earendil-works/pi-tui";

/** The account a model is under, as the picker shows it. */
export interface RowAccount {
	/** pi's id of the model's provider: an account's, as anthropic-2, or one of a provider that is no account. */
	id: string;
	/** The account's name, or the provider's when it is no account. */
	name: string;
	/** The service's id, as anthropic. */
	serviceId: string;
	/** The service's name, as Anthropic. */
	service: string;
	kind?: AccountKind;
	/** Its place in the folder's list; a provider that is no account has none and comes after the accounts. */
	order?: number;
}

export type AccountKind = "subscription" | "login" | "API key";

export interface RowModel {
	provider: string;
	id: string;
	name?: string;
}

export interface ModelRow<M extends RowModel = RowModel> {
	model: M;
	account: RowAccount;
}

export interface RowsInput<M extends RowModel> {
	/** The models pi offers, in its order. */
	models: readonly M[];
	account(provider: string): RowAccount;
	/** The session's model. */
	current?: { provider: string; id: string };
	/** The model new sessions start on, at a service. */
	defaultModel?: { service: string; id: string };
}

function groupKey(row: ModelRow): string {
	return `${row.account.serviceId}\0${row.model.id}`;
}

/** Every model under every account, ordered for the picker. */
export function modelRows<M extends RowModel>(input: RowsInput<M>): ModelRow<M>[] {
	const rows = input.models.map((model) => ({ model, account: input.account(model.provider) }));
	const current = input.current;
	const currentRow =
		current && rows.find((row) => row.model.provider === current.provider && row.model.id === current.id);
	const currentGroup = currentRow ? groupKey(currentRow) : undefined;
	const wanted = input.defaultModel;
	const defaultGroup = wanted ? `${wanted.service}\0${wanted.id}` : undefined;
	// Each group in the place of its first model in pi's order, the session's and the default first, the rest by service.
	const groups = new Map<string, ModelRow<M>[]>();
	for (const row of rows) {
		const key = groupKey(row);
		const group = groups.get(key);
		if (group) group.push(row);
		else groups.set(key, [row]);
	}
	const rank = (key: string) => (key === currentGroup ? 0 : key === defaultGroup ? 1 : 2);
	const ordered = [...groups.entries()]
		.map(([key, members], index) => ({ key, members, index }))
		.sort(
			(a, b) =>
				rank(a.key) - rank(b.key) ||
				(a.members[0]?.account.service ?? "").localeCompare(b.members[0]?.account.service ?? "") ||
				a.index - b.index,
		);
	const place = (row: ModelRow<M>) =>
		row.model.provider === current?.provider ? -1 : (row.account.order ?? Number.MAX_SAFE_INTEGER);
	return ordered.flatMap(({ members }) => [...members].sort((a, b) => place(a) - place(b)));
}

/** The rows a search matches, best first, as pi's model selector searches. */
export function searchRows<M extends RowModel>(rows: readonly ModelRow<M>[], query: string): ModelRow<M>[] {
	if (!query.trim()) return [...rows];
	return fuzzyFilter([...rows], query, (row) => {
		const { model, account } = row;
		return [
			account.name,
			model.provider,
			`${model.provider}/${model.id}`,
			`${account.name}/${model.id}`,
			account.service,
			model.id,
			model.name ?? "",
		].join(" ");
	});
}

/**
 * The row a reference names exactly, as /model takes one: a model's id after its provider's id or its account's name,
 * which names one account, or else its id alone or after its service's id, which may name several, of which the
 * session's account wins, then the folder's list.
 */
export function exactRow<M extends RowModel>(rows: readonly ModelRow<M>[], reference: string): ModelRow<M> | undefined {
	const wanted = reference.trim().toLowerCase();
	if (!wanted) return undefined;
	const named = (...names: string[]) => names.some((name) => name.toLowerCase() === wanted);
	return (
		rows.find(({ model, account }) => named(`${model.provider}/${model.id}`, `${account.name}/${model.id}`)) ??
		rows.find(({ model, account }) => named(model.id, `${account.serviceId}/${model.id}`))
	);
}

/**
 * Whether a row is among the session's scoped models, which pi's settings name by provider id, as anthropic, so a
 * scoped model counts under every account at its service, as anthropic-2, which the folder's list may name instead.
 */
export function isScopedRow(
	scoped: readonly RowModel[],
	serviceOf: (provider: string) => string,
): (row: ModelRow) => boolean {
	const keys = new Set(scoped.map((model) => `${serviceOf(model.provider)}\0${model.id}`));
	return (row) => keys.has(groupKey(row));
}

/**
 * The row Ctrl+P cycles to from the session's model: the next model in the picker's order among those a row filter
 * keeps, each on the session's account where it offers it, or else the first listed account at its service, so cycling
 * changes the model rather than the account; undefined when there is no other.
 */
export function cycledRow<M extends RowModel>(
	rows: readonly ModelRow<M>[],
	keep: (row: ModelRow<M>) => boolean,
	current: { provider: string; id: string } | undefined,
	direction: "forward" | "backward",
): ModelRow<M> | undefined {
	const choices = new Map<string, ModelRow<M>>();
	for (const row of rows) {
		if (!keep(row)) continue;
		const key = groupKey(row);
		const chosen = choices.get(key);
		if (!chosen || (row.model.provider === current?.provider && chosen.model.provider !== current.provider))
			choices.set(key, row);
	}
	const cycle = [...choices.values()];
	const at = cycle.findIndex((row) => row.model.provider === current?.provider && row.model.id === current.id);
	if (cycle.length === 0 || (cycle.length === 1 && at === 0)) return undefined;
	const step = direction === "forward" ? 1 : -1;
	const next = at === -1 ? (direction === "forward" ? 0 : cycle.length - 1) : (at + step + cycle.length) % cycle.length;
	return cycle[next];
}

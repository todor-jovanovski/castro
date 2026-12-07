// The account lists (ADR-0009): the default list, and a list for each folder that has one, in ~/.castro/config.toml.
// A project uses the list of the nearest folder with one around its main checkout, so a task's worktree made elsewhere
// still uses its project's list, and the default list when no folder around it has one.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import type { AccountListSettings } from "../settings.ts";
import type { AccountLists } from "./lists-file.ts";

/** The list a project uses: a folder's, or the default one when no folder around the project has a list. */
export interface ListInEffect {
	/** The folder whose list it is, as the file writes it; undefined for the default list. */
	folder?: string;
	accounts: string[];
}

/** A folder as the lists write it: from your home folder, as ~/projects/work, when it is inside it. */
export function folderKey(path: string, home: string = homedir()): string {
	if (path === home) return "~";
	const inside = relative(home, path);
	return inside && !inside.startsWith("..") && !inside.startsWith(sep) ? `~/${inside.split(sep).join("/")}` : path;
}

/** A list's folder on disk, as macOS keeps it, so differences in case or a link still match. */
export function folderPath(key: string, home: string = homedir()): string {
	const path = key === "~" ? home : key.startsWith("~/") ? join(home, key.slice(2)) : key;
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}

function contains(folder: string, path: string): boolean {
	return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/** The lists as they are, the default one empty until it is written. */
export function listsOf(settings: AccountListSettings): AccountLists {
	return { default: settings.default ?? [], folders: settings.folders };
}

/** The list the project whose main checkout this is uses. */
export function listInEffect(lists: AccountLists, checkout: string, home: string = homedir()): ListInEffect {
	let nearest: { folder: string; path: string; accounts: string[] } | undefined;
	for (const { folder, accounts } of lists.folders) {
		const path = folderPath(folder, home);
		if (!contains(path, checkout)) continue;
		if (!nearest || path.length > nearest.path.length) nearest = { folder, path, accounts };
	}
	return nearest ? { folder: nearest.folder, accounts: nearest.accounts } : { accounts: lists.default };
}

/** The folders a project's list may belong to: its main checkout and the folders around it, up to your home folder. */
export function foldersAround(checkout: string, home: string = homedir()): string[] {
	const folders: string[] = [];
	let folder = checkout;
	for (;;) {
		if (folder === home || (folders.length > 0 && !contains(home, folder))) break;
		folders.push(folder);
		const parent = dirname(folder);
		if (parent === folder) break;
		folder = parent;
	}
	return folders;
}

/** The lists with one changed, the default one when folder is undefined; a folder's emptied list stays, empty. */
export function withList(lists: AccountLists, folder: string | undefined, accounts: string[]): AccountLists {
	if (folder === undefined) return { ...lists, default: accounts };
	const exists = lists.folders.some((list) => list.folder === folder);
	return {
		...lists,
		folders: exists
			? lists.folders.map((list) => (list.folder === folder ? { folder, accounts } : list))
			: [...lists.folders, { folder, accounts }],
	};
}

/** The accounts of a list: the default one when folder is undefined. */
export function listAccounts(lists: AccountLists, folder: string | undefined): string[] {
	if (folder === undefined) return lists.default;
	return lists.folders.find((list) => list.folder === folder)?.accounts ?? [];
}

/** Every list with an account's name changed. */
export function renamedInLists(lists: AccountLists, from: string, to: string): AccountLists {
	const rename = (accounts: string[]) => accounts.map((name) => (name === from ? to : name));
	return {
		default: rename(lists.default),
		folders: lists.folders.map(({ folder, accounts }) => ({ folder, accounts: rename(accounts) })),
	};
}

/** Every list without an account. */
export function withoutInLists(lists: AccountLists, name: string): AccountLists {
	const without = (accounts: string[]) => accounts.filter((account) => account !== name);
	return {
		default: without(lists.default),
		folders: lists.folders.map(({ folder, accounts }) => ({ folder, accounts: without(accounts) })),
	};
}

/** The lists that name an account: "default" and the folders, as the file writes them. */
export function listsNaming(lists: AccountLists, name: string): string[] {
	return [
		...(lists.default.includes(name) ? ["default"] : []),
		...lists.folders.filter(({ accounts }) => accounts.includes(name)).map(({ folder }) => folder),
	];
}

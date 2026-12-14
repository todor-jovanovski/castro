// Removes the tools nothing uses any more from ~/.castro/tools (ADR-0018): the tools no kept version's lockfile
// pins, the mason registry releases none of them pins, and the language servers you added at versions none of those
// releases names, or that you no longer have, and what installs that were killed midway left behind. Folders being
// installed, and locks, start with a dot or end in .lock.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type ToolLockfile, toolFolderName } from "./lockfile.ts";
import { packageVersion, readRegistry } from "./mason.ts";
import { isAbandonedStagingFolder, isStagingFolder } from "./staging.ts";

export const MASON_DIR = "mason";
export const MASON_REGISTRY_DIR = "mason-registry";

/** The packages you added, from the file an editor server keeps them in. */
export function readAddedServers(file: string): string[] {
	try {
		const { added } = JSON.parse(readFileSync(file, "utf8")) as { added?: unknown };
		return Array.isArray(added) ? added.filter((name): name is string => typeof name === "string") : [];
	} catch {
		return [];
	}
}

/** Removes from toolsDir what neither these lockfiles nor these added servers need. */
export function pruneTools(toolsDir: string, lockfiles: ToolLockfile[], added: string[]): void {
	const pinned = new Set(
		lockfiles.flatMap((lockfile) => Object.entries(lockfile.tools).map(([name, tool]) => toolFolderName(name, tool))),
	);
	for (const entry of list(toolsDir)) {
		if (isStagingFolder(entry)) {
			if (isAbandonedStagingFolder(toolsDir, entry)) remove(join(toolsDir, entry));
			continue;
		}
		if (entry === MASON_DIR || entry === MASON_REGISTRY_DIR || isWorking(entry) || pinned.has(entry)) continue;
		// A pinned tool with an overlay's files over it, which a kept version's package holds.
		if (pinned.has(entry.slice(0, entry.lastIndexOf("+")))) continue;
		remove(join(toolsDir, entry));
	}

	const tags = new Set(lockfiles.map((lockfile) => lockfile.registry.tag));
	const registriesDir = join(toolsDir, MASON_REGISTRY_DIR);
	for (const tag of list(registriesDir)) {
		if (!isWorking(tag) && !tags.has(tag)) remove(join(registriesDir, tag));
	}
	// The versions the kept registries name for your servers; a registry not downloaded yet names none, and then every
	// version of your servers is kept, since the one it names cannot be known.
	const kept = new Set<string>();
	let unknown = false;
	for (const tag of tags) {
		const root = join(registriesDir, tag);
		if (!existsSync(root)) {
			unknown = true;
			continue;
		}
		for (const pkg of readRegistry(root)) {
			if (added.includes(pkg.name)) kept.add(`${pkg.name}@${packageVersion(pkg)}`);
		}
	}
	const masonDir = join(toolsDir, MASON_DIR);
	for (const entry of list(masonDir)) {
		if (isWorking(entry)) continue;
		const name = entry.slice(0, entry.lastIndexOf("@"));
		if (kept.has(entry) || (unknown && added.includes(name))) continue;
		remove(join(masonDir, entry));
	}
}

const isWorking = (entry: string) => entry.startsWith(".") || entry.endsWith(".lock");

function list(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

function remove(path: string): void {
	rmSync(path, { recursive: true, force: true, maxRetries: 2 });
}

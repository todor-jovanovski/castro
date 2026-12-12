import { constants, existsSync, readFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { basename, join } from "node:path";
import { inject } from "vitest";
import { readToolLockfile, toolFolderName } from "../../src/editor/tools/lockfile.ts";
import { SEARCH_TOOLS } from "./search-tools.ts";

// Each copy is of thousands of files, made without blocking the event loop that concurrent tests' commands report to.

/**
 * Puts the plugin folder of the package being installed into a home folder's ~/.castro, as an earlier install would
 * have, so castro update does not download the plugins again, and the search tools (seedSearchTools).
 */
export async function seedEditorPlugins(home: string, castroPackage: string): Promise<void> {
	const { editorPlugins } = (
		JSON.parse(readFileSync(join(castroPackage, "package.json"), "utf8")) as { castro: { editorPlugins: string } }
	).castro;
	const source = inject("editorPlugins");
	if (basename(source) !== editorPlugins) {
		throw new Error("The built package's plugin lockfile differs from the repository's; run npm run build");
	}
	const target = join(home, ".castro", "install", "nvim-plugins", editorPlugins);
	if (!existsSync(target)) await cp(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE });
	await seedSearchTools(home, castroPackage);
}

/**
 * Puts ripgrep and fd into a home folder's ~/.castro/tools, as Castro installs them before its first agent starts
 * online, so the editor's searches do not download them, and pi's search tools, which an offline castro links only
 * to tools already installed, find them.
 */
export async function seedSearchTools(home: string, castroPackage: string): Promise<void> {
	await seedTools(home, castroPackage, SEARCH_TOOLS);
}

/** Puts tools the tests' global setup installed into a home folder's ~/.castro/tools, as Castro would install them. */
export async function seedTools(home: string, castroPackage: string, names: readonly string[]): Promise<void> {
	const tools = readToolLockfile(castroPackage);
	for (const name of names) {
		const tool = tools.tools[name];
		if (!tool) throw new Error(`The built package's tool lockfile has no ${name}`);
		const folder = toolFolderName(name, tool);
		const seeded = join(home, ".castro", "tools", folder);
		if (!existsSync(seeded)) {
			await cp(join(inject("toolsDir"), folder), seeded, { recursive: true, mode: constants.COPYFILE_FICLONE });
		}
	}
}

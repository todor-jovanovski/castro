import { constants, cpSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { inject } from "vitest";
import { readToolLockfile, toolFolderName } from "../../src/editor/tools/lockfile.ts";
import { SEARCH_TOOLS } from "./search-tools.ts";

/**
 * Puts the plugin folder of the package being installed into a home folder's ~/.castro, as an earlier install would
 * have, so castro update does not download the plugins again, and the search tools (seedSearchTools).
 */
export function seedEditorPlugins(home: string, castroPackage: string): void {
	const { editorPlugins } = (
		JSON.parse(readFileSync(join(castroPackage, "package.json"), "utf8")) as { castro: { editorPlugins: string } }
	).castro;
	const source = inject("editorPlugins");
	if (basename(source) !== editorPlugins) {
		throw new Error("The built package's plugin lockfile differs from the repository's; run npm run build");
	}
	const target = join(home, ".castro", "install", "nvim-plugins", editorPlugins);
	if (!existsSync(target)) cpSync(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE });
	seedSearchTools(home, castroPackage);
}

/**
 * Puts ripgrep and fd into a home folder's ~/.castro/tools, as Castro installs them before its first agent starts
 * online, so the editor's searches do not download them, and pi's search tools, which an offline castro links only
 * to tools already installed, find them.
 */
export function seedSearchTools(home: string, castroPackage: string): void {
	const tools = readToolLockfile(castroPackage);
	for (const name of SEARCH_TOOLS) {
		const tool = tools.tools[name];
		if (!tool) throw new Error(`The built package's tool lockfile has no ${name}`);
		const folder = toolFolderName(name, tool);
		const seeded = join(home, ".castro", "tools", folder);
		if (!existsSync(seeded)) {
			cpSync(join(inject("toolsDir"), folder), seeded, { recursive: true, mode: constants.COPYFILE_FICLONE });
		}
	}
}

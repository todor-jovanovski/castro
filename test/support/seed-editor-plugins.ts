import { constants, cpSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { inject } from "vitest";

/**
 * Puts the plugin folder of the package being installed into a home folder's ~/.castro, as an earlier install would
 * have, so castro update does not download the plugins again.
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
	if (existsSync(target)) return;
	cpSync(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE });
}

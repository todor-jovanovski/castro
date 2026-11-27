// What a built Castro package records about itself in its package.json, for installing it (ADR-0016, ADR-0017).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRuntimePin, NEOVIM, NODE, type RuntimePin } from "./runtimes.ts";

/** A built Castro package, as `npm run build` lays it out in dist/castro. */
export interface CastroPackage {
	dir: string;
	/** Castro's version from its package.json, such as 0.1.0. */
	version: string;
	/** What identifies this build among installed versions, such as 0.1.0+3306900. */
	build: string;
	/** The Node it runs on. */
	node: RuntimePin;
	/** The Neovim its editor servers and editors run. */
	neovim: RuntimePin;
	/** Its Neovim plugin folder's id, which the plugin lockfile and the Neovim decide (ADR-0018). */
	editorPlugins: string;
}

/** A build id names a folder and is read by the launcher's shell, so it keeps to the characters versions use. */
export const BUILD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

export function readCastroPackage(dir: string): CastroPackage {
	const manifestPath = join(dir, "package.json");
	let manifest: {
		name?: unknown;
		version?: unknown;
		castro?: { build?: unknown; node?: unknown; neovim?: unknown; editorPlugins?: unknown };
	};
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(`${dir} is not a built Castro package: ${(error as Error).message}`);
	}
	const { version, castro } = manifest;
	if (manifest.name !== "castro" || typeof version !== "string" || !castro) {
		throw new Error(`${dir} is not a built Castro package; build one with npm run build`);
	}
	const { build, node, neovim, editorPlugins } = castro;
	if (typeof build !== "string" || !BUILD_ID_PATTERN.test(build)) {
		throw new Error(`${manifestPath} has no valid castro.build`);
	}
	if (!isRuntimePin(NODE, node)) throw new Error(`${manifestPath} has no valid castro.node`);
	if (!isRuntimePin(NEOVIM, neovim)) throw new Error(`${manifestPath} has no valid castro.neovim`);
	if (typeof editorPlugins !== "string" || !/^[0-9a-f]{16}$/.test(editorPlugins)) {
		throw new Error(`${manifestPath} has no valid castro.editorPlugins`);
	}
	if (!existsSync(join(dir, "bin", "castro.js"))) throw new Error(`${dir} has no bin/castro.js`);
	return { dir, version, build, node, neovim, editorPlugins };
}

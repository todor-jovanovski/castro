import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { piVersion } from "../build-info.ts";

/**
 * What castro --version prints: the build, from the package.json of the package it runs from, which is what tells
 * installed versions apart, then the pi and the Node it runs on, and the Neovim it runs.
 */
export function versionReport(): string {
	const { build, neovim } = thisPackage();
	return `castro ${build}\npi ${piVersion}\nnode ${process.versions.node}\nneovim ${neovim}`;
}

/** The build this process runs, such as 0.2.0 or 0.2.0+3c87861, or "unknown" outside a package. */
export function thisBuild(): string {
	return thisPackage().build;
}

function thisPackage(): { build: string; neovim: string } {
	const unknown = { build: "unknown", neovim: "unknown" };
	const script = process.argv[1];
	if (!script) return unknown;
	try {
		const { castro } = JSON.parse(readFileSync(join(dirname(script), "..", "package.json"), "utf8"));
		return {
			build: typeof castro?.build === "string" ? castro.build : unknown.build,
			neovim: typeof castro?.neovim?.version === "string" ? castro.neovim.version : unknown.neovim,
		};
	} catch {
		return unknown;
	}
}

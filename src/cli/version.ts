import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { piVersion } from "../build-info.ts";

/**
 * What castro --version prints: the build, from the package.json of the package it runs from, which is what tells
 * installed versions apart, then the pi and the Node it runs on.
 */
export function versionReport(): string {
	return `castro ${thisBuild()}\npi ${piVersion}\nnode ${process.versions.node}`;
}

/** The build this process runs, such as 0.2.0 or 0.2.0+3c87861, or "unknown" outside a package. */
export function thisBuild(): string {
	const script = process.argv[1];
	if (!script) return "unknown";
	try {
		const { castro } = JSON.parse(readFileSync(join(dirname(script), "..", "package.json"), "utf8"));
		return typeof castro?.build === "string" ? castro.build : "unknown";
	} catch {
		return "unknown";
	}
}

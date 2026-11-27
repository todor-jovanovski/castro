// The Node every Castro build runs on (ADR-0016): the version in .node-version, which CI and the tests also use, with
// the SHA-256 of its macOS downloads pinned in build/node/<version>.json by npm run pin-node.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isNodePin, type NodePin } from "../src/setup/castro-package.ts";
import { repoDir } from "./paths.ts";

export const nodePinsDir = join(repoDir, "build", "node");

export function pinnedNodeVersion(): string {
	const version = readFileSync(join(repoDir, ".node-version"), "utf8").trim();
	if (!/^\d+\.\d+\.\d+$/.test(version))
		throw new Error(`.node-version must name an exact Node version, not ${version}`);
	return version;
}

export function pinnedNode(): NodePin {
	const version = pinnedNodeVersion();
	const kept = readdirSync(nodePinsDir);
	if (!kept.includes(`${version}.json`)) {
		throw new Error(
			`.node-version names Node ${version}, but build/node/${version}.json is missing; run npm run pin-node`,
		);
	}
	if (kept.length > 1) {
		throw new Error(`build/node must hold only the pinned version's file (${version}.json), not ${kept.join(", ")}`);
	}
	const pin: unknown = JSON.parse(readFileSync(join(nodePinsDir, `${version}.json`), "utf8"));
	if (!isNodePin(pin) || pin.version !== version) throw new Error(`build/node/${version}.json is not a valid pin`);
	return pin;
}

// The runtimes every Castro build pins, each in build/<runtime>/<version>.json:
//   node     the version in .node-version, which CI and the tests also use, pinned by npm run pin-node (ADR-0016)
//   neovim   the version its one file names, pinned by npm run pin-neovim -- <version> (ADR-0017)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRuntimePin, NEOVIM, NODE, type Runtime, type RuntimePin } from "../src/setup/runtimes.ts";
import { repoDir } from "./paths.ts";

export function pinsDir(runtime: Runtime): string {
	return join(repoDir, "build", runtime.dir);
}

export function pinnedNodeVersion(): string {
	const version = readFileSync(join(repoDir, ".node-version"), "utf8").trim();
	if (!/^\d+\.\d+\.\d+$/.test(version))
		throw new Error(`.node-version must name an exact Node version, not ${version}`);
	return version;
}

export function pinnedNode(): RuntimePin {
	const version = pinnedNodeVersion();
	if (!readdirSync(pinsDir(NODE)).includes(`${version}.json`)) {
		throw new Error(
			`.node-version names Node ${version}, but build/node/${version}.json is missing; run npm run pin-node`,
		);
	}
	return readPin(NODE);
}

export function pinnedNeovim(): RuntimePin {
	return readPin(NEOVIM);
}

/** The one pin in build/<runtime>. */
function readPin(runtime: Runtime): RuntimePin {
	const dir = `build/${runtime.dir}`;
	const kept = readdirSync(pinsDir(runtime));
	if (kept.length !== 1 || !kept[0]?.endsWith(".json")) {
		throw new Error(`${dir} must hold exactly one pin, <version>.json, not ${kept.join(", ") || "nothing"}`);
	}
	const file = kept[0];
	const pin: unknown = JSON.parse(readFileSync(join(pinsDir(runtime), file), "utf8"));
	if (!isRuntimePin(runtime, pin) || `${pin.version}.json` !== file) {
		throw new Error(`${dir}/${file} is not a valid pin of ${runtime.name}`);
	}
	return pin;
}

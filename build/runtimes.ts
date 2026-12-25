// The runtimes every Castro build pins, each in build/<runtime>/<version>.json:
//   node          the version in .node-version, which CI and the tests also use, pinned by npm run pin-node (ADR-0016)
//   ripgrep, fd   the version their one file names, pinned by npm run pin-search-tool
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRuntimePin, NODE, RUNTIMES, type Runtime, type RuntimePin } from "../src/setup/runtimes.ts";
import { repoDir } from "./paths.ts";

export function pinnedNodeVersion(): string {
	const version = readFileSync(join(repoDir, ".node-version"), "utf8").trim();
	if (!/^\d+\.\d+\.\d+$/.test(version))
		throw new Error(`.node-version must name an exact Node version, not ${version}`);
	return version;
}

/** The one pin in build/<runtime>. */
export function pinned(runtime: Runtime): RuntimePin {
	const dir = `build/${runtime.dir}`;
	const kept = readdirSync(join(repoDir, dir));
	const [file] = kept;
	if (kept.length !== 1 || !file?.endsWith(".json")) {
		throw new Error(`${dir} must hold exactly one pin, <version>.json, not ${kept.join(", ") || "nothing"}`);
	}
	const pin: unknown = JSON.parse(readFileSync(join(repoDir, dir, file), "utf8"));
	if (!isRuntimePin(runtime, pin) || `${pin.version}.json` !== file) {
		throw new Error(`${dir}/${file} is not a valid pin of ${runtime.name}`);
	}
	if (runtime === NODE && pin.version !== pinnedNodeVersion()) {
		throw new Error(
			`.node-version names Node ${pinnedNodeVersion()}, but ${dir} pins ${pin.version}; run npm run pin-node`,
		);
	}
	return pin;
}

/** Every runtime's pin, as the package's manifest holds them. */
export function pinnedRuntimes(): Record<Runtime["dir"], RuntimePin> {
	const pins = RUNTIMES.map((runtime) => [runtime.dir, pinned(runtime)]);
	return Object.fromEntries(pins) as Record<Runtime["dir"], RuntimePin>;
}

/** Makes a pin its runtime's one. */
export function writePin(runtime: Runtime, pin: RuntimePin): void {
	const dir = join(repoDir, "build", runtime.dir);
	mkdirSync(dir, { recursive: true });
	for (const file of readdirSync(dir)) rmSync(join(dir, file));
	writeFileSync(join(dir, `${pin.version}.json`), `${JSON.stringify(pin, null, "\t")}\n`);
	console.log(`Pinned ${runtime.name} ${pin.version}'s macOS downloads in build/${runtime.dir}/${pin.version}.json`);
}

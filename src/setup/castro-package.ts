// What a built Castro package records about itself in its package.json, for installing it (ADR-0016).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUILD_ID_PATTERN } from "./install-layout.ts";
import { isRuntimePin, RUNTIMES, type Runtime, type RuntimePin } from "./runtimes.ts";

/** Where a version's releases come from, and the workflow their attestations must name (ADR-0021). */
export interface ReleaseSource {
	/** The GitHub repository, as owner/name. */
	repository: string;
	/** The workflow that builds and attests them, as a path in the repository. */
	workflow: string;
}

/** A built Castro package, as `npm run build` lays it out in dist/castro, with the pin of each runtime it runs. */
export interface CastroPackage extends Record<Runtime["dir"], RuntimePin> {
	dir: string;
	/** Castro's version from its package.json, such as 0.1.0. */
	version: string;
	/** What identifies this build among installed versions, such as 0.1.0+3306900. */
	build: string;
	/** Where its releases come from; versions from before releases have none, and update only from a local build. */
	releases?: ReleaseSource;
}

/** The folder of the version this process runs: an installed version, or a built package run from where it is. */
export function thisPackageDir(): string {
	const script = process.argv[1];
	if (!script) throw new Error("Castro cannot tell which of its versions this is");
	return dirname(dirname(script));
}

export function readCastroPackage(dir: string): CastroPackage {
	const manifestPath = join(dir, "package.json");
	let manifest: { name?: unknown; version?: unknown; castro?: Record<string, unknown> };
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(`${dir} is not a built Castro package: ${(error as Error).message}`);
	}
	const { version, castro } = manifest;
	if (manifest.name !== "castro" || typeof version !== "string" || !castro) {
		throw new Error(`${dir} is not a built Castro package; build one with npm run build`);
	}
	const { build, releases } = castro;
	if (typeof build !== "string" || !BUILD_ID_PATTERN.test(build)) {
		throw new Error(`${manifestPath} has no valid castro.build`);
	}
	const pinOf = (runtime: Runtime) => {
		const pin = castro[runtime.dir];
		if (!isRuntimePin(runtime, pin)) throw new Error(`${manifestPath} has no valid castro.${runtime.dir}`);
		return pin;
	};
	if (!existsSync(join(dir, "bin", "castro.js"))) throw new Error(`${dir} has no bin/castro.js`);
	return {
		dir,
		version,
		build,
		...(Object.fromEntries(RUNTIMES.map((runtime) => [runtime.dir, pinOf(runtime)])) as Record<
			Runtime["dir"],
			RuntimePin
		>),
		releases: isReleaseSource(releases) ? releases : undefined,
	};
}

/**
 * Whether an installed version sets up what changes with the version as it becomes current, with castro __current; the
 * first versions did not, and take the command for a message.
 */
export function hasCurrentStep(dir: string): boolean {
	try {
		return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).castro?.currentStep === true;
	} catch {
		return false;
	}
}

function isReleaseSource(value: unknown): value is ReleaseSource {
	if (typeof value !== "object" || value === null) return false;
	const { repository, workflow } = value as Partial<ReleaseSource>;
	return (
		typeof repository === "string" &&
		/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository) &&
		typeof workflow === "string" &&
		/^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/.test(workflow)
	);
}

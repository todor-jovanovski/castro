// Imported by pi's patched build script (CASTRO_BUILD_HOOKS) to add Castro's code to pi's main build.
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import type { BuildOptions, Plugin } from "esbuild";
import { SCAN_WORKER_ENTRY } from "../src/history/scan-in-background.ts";
import { castroSourceDir, isInside, packageName, readPackageVersion, repoDir } from "./paths.ts";

const piInstallDir = requiredEnv("CASTRO_PI_INSTALL_DIR");

/**
 * Castro's entry joins pi's main build, so Castro's code and pi share one module graph, with the session index's scan
 * as an entry of its own, which runs on a worker thread.
 */
export function extendMainBuild(options: BuildOptions): BuildOptions {
	const piVersion = readPackageVersion(join(piInstallDir, "node_modules", "@earendil-works", "pi-coding-agent"));
	if (Array.isArray(options.entryPoints) || !options.entryPoints) {
		throw new Error("pi's main build no longer names its entry points; Castro's build hooks need updating");
	}
	return {
		...options,
		entryPoints: {
			...options.entryPoints,
			castro: join(castroSourceDir, "cli", "main.ts"),
			[SCAN_WORKER_ENTRY]: join(castroSourceDir, "history", "scan-worker.ts"),
		},
		define: {
			...options.define,
			PI_VERSION: JSON.stringify(piVersion),
		},
		plugins: [...(options.plugins ?? []), sharePiModules],
	};
}

const RESOLVING_FROM_PI = Symbol("resolving from pi's installed packages");

/**
 * Resolves the packages Castro's code imports from pi's installed packages whenever they are there, so Castro and pi
 * use one copy of every module they share; pi's libraries keep global state.
 * Castro's own copy of such a package, which its tests and type checks use, must be the same version.
 */
const sharePiModules: Plugin = {
	name: "castro-share-pi-modules",
	setup(build) {
		build.onResolve({ filter: /^[^./]/ }, async (args) => {
			if (args.pluginData === RESOLVING_FROM_PI || isBuiltin(args.path) || !isInside(args.importer, castroSourceDir)) {
				return undefined;
			}
			const fromPi = await build.resolve(args.path, {
				kind: args.kind,
				resolveDir: piInstallDir,
				pluginData: RESOLVING_FROM_PI,
			});
			// Resolving walks up from pi's install to the repository's own node_modules, which is Castro's copy.
			if (fromPi.errors.length > 0 || !isInside(fromPi.path, piInstallDir)) return undefined;
			const name = packageName(args.path);
			const piVersion = readPackageVersion(join(piInstallDir, "node_modules", name));
			const castroVersion = readPackageVersion(join(repoDir, "node_modules", name));
			if (castroVersion !== piVersion) {
				const has = `Castro has ${name} ${castroVersion ?? "(not installed)"} in node_modules, but pi's lockfile has ${piVersion}`;
				// After pulling a pi upgrade, package.json is right and only node_modules is behind it.
				const fix = pinnedVersion(name) === piVersion ? "run npm ci" : "pin the same version in package.json";
				return { errors: [{ text: `${has}; ${fix}` }] };
			}
			return fromPi;
		});
	},
};

/** The version Castro's package.json pins a package at. */
function pinnedVersion(name: string): string | undefined {
	const manifest = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8")) as {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};
	return manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
}

function requiredEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set; the build sets it before running pi's build script`);
	return value;
}

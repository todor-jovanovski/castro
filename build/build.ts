// Builds Castro's package into dist/castro (ADR-0014):
//   package.json     Castro's version, the id of this build, the Node it runs on and the Neovim it runs (ADR-0016,
//                    ADR-0017), that it writes what changes with the version when it becomes current, and where its
//                    releases come from (ADR-0021)
//   bin/castro.js    the castro launcher
//   bin/npm          npm on Castro's own Node, for pi's package installs
//   pi/              laid out like pi's npm package, with pi's version and a piConfig that names it castro;
//                    its dist/bundle holds pi and Castro, built by pi's own build script, and pi-tui's native helper
//                    for macOS, which reads the clipboard and the modifier keys
//   node_modules/    the packages the bundle loads at runtime, from pi's installer lockfile, and Castro's own that
//                    bundling breaks, from Castro's lockfile (src/unbundled.ts)
//   nvim/            Castro's Neovim configuration, whose plugin lockfile with the Neovim decides the id of the plugin
//                    folder, castro.editorPlugins (ADR-0018)
//   debugger/        what the debugger puts in the programs it debugs: python/, the hook every Python process of a run
//                    or of a command under the debugger loads (debugger/python/sitecustomize.py)
//   debugger/meteor/ Castro's build of two of .NET Meteor's debugger's assemblies, which go over Meteor's release as it
//                    installs (build/meteor-debugger.ts)
//   herdr-plugin/    Castro's herdr plugin, its manifest naming this build as its version
//   LICENSE          Castro's license
//   THIRD-PARTY-NOTICES.md  the license notices of every package whose code the package carries
// It builds in a staging folder and moves the result into place, so a failed or interrupted build leaves the last
// good package, never half of one.
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative } from "node:path";
import { editorPluginsId } from "../src/editor/plugins.ts";
import type { RuntimePin } from "../src/setup/runtimes.ts";
import { UNBUNDLED_PACKAGES } from "../src/unbundled.ts";
import { buildId } from "./build-id.ts";
import { withBuildLock } from "./lock.ts";
import { buildMeteorAssemblies, METEOR_ASSEMBLIES } from "./meteor-debugger.ts";
import { thirdPartyNotices } from "./notices.ts";
import { packageDir, packageName, repoDir, workDir } from "./paths.ts";
import { type PiBuild, preparePiBuild, runPiBuildScript } from "./pi-build.ts";
import { releaseSource } from "./release-source.ts";
import { pinnedNeovim, pinnedNode } from "./runtimes.ts";

await withBuildLock(async () => {
	const castroManifest = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8")) as Record<string, unknown>;
	const castroBuild = buildId(String(castroManifest.version));
	const node = pinnedNode();
	const neovim = pinnedNeovim();
	const piBuild = preparePiBuild();
	const staging = join(workDir, "package");
	const bundleDir = join(staging, "pi", "dist", "bundle");
	rmSync(staging, { recursive: true, force: true });

	copyPiPackage(join(piBuild.installDir, "node_modules", "@earendil-works", "pi-coding-agent"), join(staging, "pi"));
	runPiBuildScript(piBuild, bundleDir, { withCastro: true });
	copyNativeHelpers(piBuild.installDir, bundleDir);
	const runtimePackages = [
		...copyRuntimePackages(runtimeSpecifiers(piBuild, bundleDir), piBuild.installDir, join(staging, "node_modules")),
		...copyRuntimePackages(new Set(UNBUNDLED_PACKAGES), repoDir, join(staging, "node_modules")),
	];
	for (const name of UNBUNDLED_PACKAGES) {
		if (!existsSync(join(staging, "node_modules", name, "package.json"))) {
			throw new Error(`${name}, which Castro loads unbundled, is not installed; run npm ci`);
		}
	}
	cpSync(join(repoDir, "nvim"), join(staging, "nvim"), { recursive: true });
	cpSync(join(repoDir, "debugger"), join(staging, "debugger"), {
		recursive: true,
		filter: (source) => !source.endsWith("__pycache__"),
	});
	// Left out only by CI's jobs whose tests need none of it (.github/workflows/ci.yml).
	const meteor = process.env.CASTRO_BUILD_WITHOUT_MAUI === "true" ? undefined : await buildMeteorAssemblies();
	if (meteor) {
		mkdirSync(join(staging, "debugger", "meteor"), { recursive: true });
		for (const name of METEOR_ASSEMBLIES)
			copyFileSync(join(meteor.dir, name), join(staging, "debugger", "meteor", name));
	}
	copyHerdrPlugin(join(staging, "herdr-plugin"), castroBuild);
	copyFileSync(join(repoDir, "LICENSE"), join(staging, "LICENSE"));
	writeFileSync(
		join(staging, "THIRD-PARTY-NOTICES.md"),
		thirdPartyNotices([piBuild.installDir, repoDir], readFileSync(piBuild.licensePath, "utf8"), meteor?.notices ?? []),
	);
	writeCastroPackage(staging, castroManifest, castroBuild, node, neovim, editorPluginsId(neovim.version, staging));

	rmSync(packageDir, { recursive: true, force: true });
	mkdirSync(dirname(packageDir), { recursive: true });
	renameSync(staging, packageDir);
	console.log(
		`Built ${relative(repoDir, packageDir)} (${castroBuild}) on pi ${piBuild.version}, Node ${node.version} and Neovim ${neovim.version}, with ${runtimePackages.join(", ")}`,
	);
});

/** Copies the herdr plugin, with this build's id as its version, which herdr shows for the plugin it has linked. */
function copyHerdrPlugin(to: string, castroBuild: string): void {
	cpSync(join(repoDir, "herdr-plugin"), to, { recursive: true });
	const manifest = join(to, "herdr-plugin.toml");
	const text = readFileSync(manifest, "utf8");
	const versioned = text.replace(/^version = ".*"$/m, `version = "${castroBuild}"`);
	if (versioned === text) throw new Error("herdr-plugin/herdr-plugin.toml has no version line for the build to set");
	writeFileSync(manifest, versioned);
}

/**
 * Copies pi's npm package without its unbundled modules, which the bundle replaces.
 * pi reads the rest relative to its package folder: themes, interactive assets, HTML export templates, and the
 * README, changelog, docs and examples its system prompt points the agent at.
 */
function copyPiPackage(from: string, to: string): void {
	for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = relative(from, join(entry.parentPath, entry.name));
		if (path.startsWith("dist/bundle/") || isUnbundledModule(from, path)) continue;
		mkdirSync(dirname(join(to, path)), { recursive: true });
		copyFileSync(join(from, path), join(to, path));
	}
	// pi reads its files from src/ instead of dist/ when its package folder has one.
	if (existsSync(join(to, "src")))
		throw new Error("pi's package now has a src folder, which would redirect pi's reads");

	const manifest = JSON.parse(readFileSync(join(from, "package.json"), "utf8")) as Record<string, unknown>;
	// pi takes its name, its settings folder (~/.castro/agent) and projects' folders (.castro) from piConfig.
	manifest.piConfig = { name: "castro", configDir: ".castro" };
	writeFileSync(join(to, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
}

/** A compiled module of pi's unbundled dist, as opposed to an asset such as an export template's template.js. */
function isUnbundledModule(packageRoot: string, path: string): boolean {
	if (!path.startsWith("dist/")) return false;
	if (path.endsWith(".d.ts") || path.endsWith(".d.ts.map") || path.endsWith(".js.map")) return true;
	return path.endsWith(".js") && existsSync(join(packageRoot, `${path.slice(0, -".js".length)}.d.ts`));
}

/**
 * Copies pi-tui's native helper for macOS beside the bundle, where pi-tui looks for it once it is bundled: Ctrl+V pastes
 * images and copied files with it, and reads the clipboard's text, and Apple's Terminal tells Shift+Enter by it.
 * pi's own package finds it in its installed pi-tui, which the bundle replaces, and without it those fail silently.
 */
function copyNativeHelpers(installDir: string, bundleDir: string): void {
	const prebuilds = join("native", "darwin", "prebuilds");
	const from = join(installDir, "node_modules", "@earendil-works", "pi-tui", prebuilds);
	const helpers = readdirSync(from, { recursive: true, withFileTypes: true }).filter(
		(entry) => entry.isFile() && entry.name.endsWith(".node"),
	);
	for (const arch of ["arm64", "x64"]) {
		if (!helpers.some((entry) => entry.parentPath.endsWith(`darwin-${arch}`))) {
			throw new Error(`pi-tui no longer ships its native helper for darwin-${arch} in ${from}`);
		}
	}
	for (const entry of helpers) {
		const path = relative(from, join(entry.parentPath, entry.name));
		mkdirSync(dirname(join(bundleDir, prebuilds, path)), { recursive: true });
		copyFileSync(join(from, path), join(bundleDir, prebuilds, path));
	}
}

/**
 * What the bundle may load from node_modules at runtime, which pi's own package gets from its dependencies:
 * the packages pi's build script leaves external, which its own check of the build's imports enforces, and those the
 * bundle resolves by path, such as QuickJS's wasm file. The latter can include ones only pi's unbundled mode needs.
 */
function runtimeSpecifiers(piBuild: PiBuild, bundleDir: string): Set<string> {
	const script = readFileSync(piBuild.scriptPath, "utf8");
	const declared = /const allowedExternalPackages = new Set\(\[([^\]]*)\]\)/.exec(script)?.[1];
	if (declared === undefined) {
		throw new Error("pi's build script no longer declares allowedExternalPackages; update runtimeSpecifiers");
	}
	const specifiers = new Set([...declared.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? ""));
	for (const entry of readdirSync(bundleDir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
		const code = readFileSync(join(entry.parentPath, entry.name), "utf8");
		for (const match of code.matchAll(/\.resolve\(\s*"([^".][^"]*)"\s*\)/g)) {
			if (match[1] && !isBuiltin(match[1])) specifiers.add(match[1]);
		}
	}
	return specifiers;
}

/**
 * Copies the packages named by these specifiers from pi's install, with what they depend on.
 * Optional ones that pi's installer leaves out, such as bufferutil, are left out the same way, as are specifiers that
 * name no installed package.
 */
function copyRuntimePackages(specifiers: Set<string>, installDir: string, nodeModulesDir: string): string[] {
	const lockfile = JSON.parse(readFileSync(join(installDir, "package-lock.json"), "utf8")) as {
		packages: Record<string, { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }>;
	};
	const installed = (lockPath: string) => lockPath in lockfile.packages && existsSync(join(installDir, lockPath));

	const lockPaths = new Set<string>();
	const add = (lockPath: string) => {
		if (lockPaths.has(lockPath)) return;
		lockPaths.add(lockPath);
		const entry = lockfile.packages[lockPath];
		for (const dependency of Object.keys({ ...entry?.dependencies, ...entry?.optionalDependencies })) {
			const dependencyPath = locateDependency(lockPath, dependency, installed);
			if (dependencyPath) add(dependencyPath);
		}
	};
	for (const specifier of specifiers) {
		const lockPath = `node_modules/${packageName(specifier)}`;
		if (installed(lockPath)) add(lockPath);
	}

	// Copying a package copies the packages nested in it.
	const outermost = [...lockPaths].filter((path) => ![...lockPaths].some((other) => path.startsWith(`${other}/`)));
	for (const lockPath of outermost) {
		cpSync(join(installDir, lockPath), join(nodeModulesDir, relative("node_modules", lockPath)), { recursive: true });
	}
	return outermost.map((path) => relative("node_modules", path)).sort();
}

/** Where npm installed a package's dependency: nested inside it, inside its parents, or at the top. */
function locateDependency(from: string, dependency: string, installed: (lockPath: string) => boolean) {
	let base = from;
	while (true) {
		const candidate = `${base}/node_modules/${dependency}`;
		if (installed(candidate)) return candidate;
		const parent = base.lastIndexOf("/node_modules/");
		if (parent === -1) break;
		base = base.slice(0, parent);
	}
	const topLevel = `node_modules/${dependency}`;
	return installed(topLevel) ? topLevel : undefined;
}

function writeCastroPackage(
	packageDir: string,
	manifest: Record<string, unknown>,
	castroBuild: string,
	node: RuntimePin,
	neovim: RuntimePin,
	editorPlugins: string,
): void {
	const castroManifest = {
		name: manifest.name,
		version: manifest.version,
		description: manifest.description,
		license: manifest.license,
		homepage: manifest.homepage,
		repository: manifest.repository,
		private: true,
		type: "module",
		bin: { castro: "bin/castro.js" },
		engines: manifest.engines,
		castro: {
			build: castroBuild,
			node,
			neovim,
			editorPlugins,
			writesKeys: true,
			currentStep: true,
			releases: releaseSource(manifest),
		},
	};
	writeFileSync(join(packageDir, "package.json"), `${JSON.stringify(castroManifest, null, "\t")}\n`);

	const launcher = join(packageDir, "bin", "castro.js");
	mkdirSync(dirname(launcher), { recursive: true });
	writeFileSync(
		launcher,
		`#!/usr/bin/env node
import { enableCompileCache } from "node:module";

enableCompileCache();
await import("../pi/dist/bundle/castro.js");
`,
	);
	chmodSync(launcher, 0o755);

	// Installed, a version has a `node` link to the Node it runs on (src/setup/install-layout.ts).
	const npm = join(packageDir, "bin", "npm");
	writeFileSync(
		npm,
		`#!/bin/sh
# npm on the Node this version of Castro runs on, for pi's package installs (ADR-0016). Lifecycle scripts, and the
# node-gyp builds they start, find that Node first on the PATH, so compiled parts are built for it.
castro_node_bin=$(cd "\${0%/*}/../node/bin" && pwd) || exit 1
PATH=$castro_node_bin:$PATH
export PATH
exec "$castro_node_bin/node" "$castro_node_bin/../lib/node_modules/npm/bin/npm-cli.js" "$@"
`,
	);
	chmodSync(npm, 0o755);
}

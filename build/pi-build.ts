// pi's own build script for the pinned pi version, patched for Castro, and the installed packages it builds from.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyPatch } from "diff";
import { readPackageVersion, repoDir, workDir } from "./paths.ts";

export interface PiBuild {
	version: string;
	/** pi's installed packages, from pi's installer lockfile. */
	installDir: string;
	/** pi's build script with Castro's patch applied. */
	scriptPath: string;
	/** pi's license, from its repository at the pinned tag. */
	licensePath: string;
}

const piSourcesDir = join(repoDir, "build", "pi");
const hooksPath = join(repoDir, "build", "castro-build-hooks.ts");

// The arguments pi's own installer gives npm (runManagedNpmCi in pi's package-manager-cli.ts).
const PI_INSTALLER_NPM_CI_ARGS = [
	"ci",
	"--ignore-scripts",
	"--omit=dev",
	"--include=optional",
	"--no-fund",
	"--no-audit",
	"--loglevel=error",
	"--progress=false",
];

export function preparePiBuild(): PiBuild {
	const version = pinnedPiVersion();
	const sourceDir = join(piSourcesDir, version);
	const versionWorkDir = join(workDir, `pi-${version}`);
	const installDir = installPi(sourceDir, join(versionWorkDir, "install"));
	const installedVersion = readPackageVersion(join(installDir, "node_modules", "@earendil-works", "pi-coding-agent"));
	if (installedVersion !== version) {
		throw new Error(`build/pi/${version}/install-lock installs pi ${installedVersion}, not ${version}`);
	}
	const scriptPath = join(versionWorkDir, "build-coding-agent-bundle.mjs");
	writeFileSync(scriptPath, patchedBuildScript(sourceDir, version));
	const licensePath = join(sourceDir, "LICENSE");
	if (!existsSync(licensePath)) throw new Error(`build/pi/${version} has no LICENSE from pi's repository`);
	return { version, installDir, scriptPath, licensePath };
}

/** Runs pi's patched build script into bundleDir, with Castro's code in the main build or, for the reproduction check, without. */
export function runPiBuildScript(piBuild: PiBuild, bundleDir: string, { withCastro }: { withCastro: boolean }): void {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		CASTRO_PI_INSTALL_DIR: piBuild.installDir,
		CASTRO_BUNDLE_DIR: bundleDir,
	};
	if (withCastro) env.CASTRO_BUILD_HOOKS = pathToFileURL(hooksPath).href;
	else delete env.CASTRO_BUILD_HOOKS;
	run(process.execPath, [piBuild.scriptPath], { env });
}

/** The pi version in package.json, which must have its build script and lockfile in build/pi/<version>. */
function pinnedPiVersion(): string {
	const manifest = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8")) as {
		dependencies: Record<string, string>;
	};
	const piPackages = Object.entries(manifest.dependencies).filter(([name]) => name.startsWith("@earendil-works/"));
	const versions = new Set(piPackages.map(([, version]) => version));
	const [version] = versions;
	if (versions.size !== 1 || !version) {
		throw new Error(`package.json must pin every @earendil-works package to one pi version, not ${[...versions]}`);
	}
	const kept = readdirSync(piSourcesDir);
	if (!kept.includes(version)) {
		throw new Error(`package.json pins pi ${version}, but build/pi/${version} is missing`);
	}
	if (kept.length > 1) {
		throw new Error(`build/pi must hold only the pinned version's folder (${version}), not ${kept.join(", ")}`);
	}
	return version;
}

/** Installs pi's packages from its installer lockfile as pi's installer does, unless they already are. */
function installPi(sourceDir: string, installDir: string): string {
	const manifest = readFileSync(join(sourceDir, "install-lock", "package.json"));
	const lockfile = readFileSync(join(sourceDir, "install-lock", "package-lock.json"));
	const stamp = createHash("sha256").update(manifest).update(lockfile).digest("hex");
	const stampPath = join(installDir, ".castro-install-stamp");
	const installed = existsSync(stampPath) && readFileSync(stampPath, "utf8") === stamp;
	if (installed && existsSync(join(installDir, "node_modules"))) return installDir;

	rmSync(installDir, { recursive: true, force: true });
	mkdirSync(installDir, { recursive: true });
	writeFileSync(join(installDir, "package.json"), manifest);
	writeFileSync(join(installDir, "package-lock.json"), lockfile);
	run("npm", PI_INSTALLER_NPM_CI_ARGS, { cwd: installDir });
	writeFileSync(stampPath, stamp);
	return installDir;
}

function patchedBuildScript(sourceDir: string, version: string): string {
	const script = readFileSync(join(sourceDir, "build-coding-agent-bundle.mjs"), "utf8");
	const patch = readFileSync(join(sourceDir, "castro.patch"), "utf8");
	const patched = applyPatch(script, patch);
	if (patched === false) {
		throw new Error(`build/pi/${version}/castro.patch no longer applies to pi ${version}'s build script`);
	}
	return patched;
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }): void {
	const result = spawnSync(command, args, { ...options, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(" ")} failed with ${result.signal ?? `exit code ${result.status}`}`);
	}
}

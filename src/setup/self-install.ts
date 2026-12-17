// castro update has a package install itself (ADR-0026): it runs the package's own bin/castro.js update --self --from
// <its folder> on the package's own Node, so a release's files are only ever read by the code that came with them. What
// this module reads of a package is all an installed version may rely on in a newer one, so it reads no more than that.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startingEnvironment } from "../agent/environment.ts";
import { log as logToFile } from "../log.ts";
import { thisPackageDir } from "./castro-package.ts";
import { BUILD_ID_PATTERN } from "./install-layout.ts";
import { currentPlatform, fetchRuntime, NODE, type Platform, type RuntimeBuild } from "./runtimes.ts";

/** A package to have install itself: its folder, its build, and the Node it runs on here. */
export interface Installable {
	dir: string;
	build: string;
	node: RuntimeBuild;
}

/** Reads what a package needs to install itself, and nothing else, so a newer package's other changes never matter. */
export function readInstallable(dir: string, platform: Platform = currentPlatform()): Installable {
	const manifestPath = join(dir, "package.json");
	let manifest: { name?: unknown; castro?: { build?: unknown; node?: unknown } };
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(`${dir} is not a Castro package: ${(error as Error).message}`);
	}
	if (manifest.name !== "castro" || typeof manifest.castro !== "object" || manifest.castro === null) {
		throw new Error(`${dir} is not a Castro package`);
	}
	const { build, node } = manifest.castro;
	if (typeof build !== "string" || !BUILD_ID_PATTERN.test(build)) {
		throw new Error(`${manifestPath} has no valid castro.build`);
	}
	const pin = node as { version?: unknown; downloads?: Record<string, { file?: unknown; sha256?: unknown }> };
	const version = pin?.version;
	const download = pin?.downloads?.[platform];
	if (
		typeof version !== "string" ||
		!/^\d+\.\d+\.\d+$/.test(version) ||
		download?.file !== NODE.file(version, platform) ||
		typeof download.sha256 !== "string" ||
		!/^[0-9a-f]{64}$/.test(download.sha256)
	) {
		throw new Error(`${manifestPath} names no Node for ${platform} in castro.node`);
	}
	if (!existsSync(join(dir, "bin", "castro.js"))) throw new Error(`${dir} has no bin/castro.js`);
	return { dir, build, node: { version, platform, file: download.file, sha256: download.sha256 } };
}

/** Whether a folder is the package this process runs, which its own code installs here and now. */
export function isThisPackage(dir: string): boolean {
	try {
		return realpathSync(dir) === realpathSync(thisPackageDir());
	} catch {
		return false;
	}
}

export interface InstallItselfOptions {
	/** Installs the package again even if its build is already installed. */
	force: boolean;
	/** Where installed Nodes are, as ~/.castro/install/node. */
	nodeDir: string;
	log: (line: string) => void;
	/** The installer's environment; the one castro was started with unless a test says otherwise. */
	env?: NodeJS.ProcessEnv;
	/** How long to wait before each try again of a download that failed on the way, for a test. */
	retryDelaysMs?: readonly number[];
}

/**
 * Runs a package's own installer on the package's own Node, which says what it does as it goes, and fails as it fails.
 * The Node is the one installed already, or else one downloaded into a temporary folder, which the installer then
 * installs from there rather than download it again.
 */
export async function installItself(pkg: Installable, options: InstallItselfOptions): Promise<void> {
	const env = { ...(options.env ?? startingEnvironment()) };
	let node = join(options.nodeDir, `${pkg.node.version}-${pkg.node.platform}`, NODE.program);
	let temporary: string | undefined;
	try {
		if (!existsSync(node)) {
			temporary = mkdtempSync(join(tmpdir(), "castro-self-install-"));
			const fetched = await fetchRuntime(NODE, pkg.node, temporary, {
				log: options.log,
				mirror: env[NODE.mirrorVariable],
				retryDelaysMs: options.retryDelaysMs,
			});
			node = join(fetched, NODE.program);
			env[NODE.mirrorVariable] = pathToFileURL(join(temporary, "mirror")).href;
		}
		const args = [join(pkg.dir, "bin", "castro.js"), "update", "--self", "--from", pkg.dir];
		if (options.force) args.push("--force");
		logToFile("update", `had ${pkg.build} install itself from ${pkg.dir}`);
		const ended = await runInstaller(node, args, env);
		if (ended.signal) throw new Error(`Castro ${pkg.build}'s installer was stopped by ${ended.signal}`);
		if (ended.code !== 0) {
			throw new Error(`Castro ${pkg.build}'s installer exited with ${ended.code}; what it printed above says why`);
		}
	} finally {
		if (temporary) rmSync(temporary, { recursive: true, force: true });
	}
}

/** The signals that stop castro update, which reach the installer too, so it is never left running on its own. */
const STOPPING: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Runs an installer to its end. A signal that would stop castro update goes to the installer instead, which a terminal's
 * Ctrl+C reaches anyway, so castro update outlives it and removes what it downloaded for it.
 */
function runInstaller(
	node: string,
	args: string[],
	env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
	return new Promise((resolve, reject) => {
		const installer = spawn(node, args, { env, stdio: "inherit" });
		const forward = (signal: NodeJS.Signals) => installer.kill(signal);
		for (const signal of STOPPING) process.on(signal, forward);
		const done = () => {
			for (const signal of STOPPING) process.off(signal, forward);
		};
		installer.once("error", (error) => {
			done();
			reject(error);
		});
		installer.once("close", (code, signal) => {
			done();
			resolve({ code, signal });
		});
	});
}

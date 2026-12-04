// Installs built Castro packages as versions side by side, switches between them, and keeps the launcher and its
// link on the PATH in place (ADR-0004, ADR-0016, ADR-0017), and herdr's plugin registered from the current version
// (src/herdr/plugin.ts). The layout is described in install-layout.ts.
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	constants,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { CURRENT_STEP_COMMAND, KEYS_STEP_COMMAND } from "../cli/route.ts";
import { installEditorPlugins } from "../editor/plugins.ts";
import { liveEditorServers } from "../editor/server.ts";
import { readToolLockfile } from "../editor/tools/lockfile.ts";
import { pruneTools, readAddedServers } from "../editor/tools/prune.ts";
import { type HerdrCli, registeredVersion, registerHerdrPlugin } from "../herdr/plugin.ts";
import { log as logToFile } from "../log.ts";
import { confirmOpenSessions, type OpenSessionRecord, openSessions } from "../sessions/open-sessions.ts";
import { castroAgentDir } from "./agent-dir.ts";
import { type CastroPackage, readCastroPackage } from "./castro-package.ts";
import { type InstallLayout, readCurrent, readPrevious, versionDir, versionNode } from "./install-layout.ts";
import { withInstallLock } from "./install-lock.ts";
import { installedNodeMajors, prunePackageFolders } from "./package-folders.ts";
import { runningVersions } from "./running.ts";
import { type EnsureRuntimeOptions, ensureRuntime, NEOVIM, NODE, type Runtime } from "./runtimes.ts";

export interface InstallerOptions {
	log: (line: string) => void;
	node?: Omit<EnsureRuntimeOptions, "log">;
	neovim?: Omit<EnsureRuntimeOptions, "log">;
	/** The herdr to register the version that becomes current's plugin with; none is registered without it. */
	herdr?: HerdrCli;
	/** The PATH to check the launcher's link against; the caller's own by default. */
	path?: string;
	/** How long to wait for the install lock while another castro holds it; 10 s unless a test says otherwise. */
	lockWaitMs?: number;
	/** The environment the version that becomes current writes its keys in; the caller's own by default. */
	env?: NodeJS.ProcessEnv;
}

export interface InstallOptions extends InstallerOptions {
	/** Installs the package again even if its build is already installed. */
	force?: boolean;
}

/** Installs a built package as a new version and makes it current. */
export async function installVersion(
	layout: InstallLayout,
	pkg: CastroPackage,
	options: InstallOptions,
): Promise<void> {
	const { log } = options;
	await withInstallLock(layout, options.lockWaitMs, async () => {
		cleanStaging(layout);
		const target = versionDir(layout, pkg.build);
		const problem = existsSync(target) ? versionProblem(layout, pkg.build) : "missing";
		if (problem === undefined && !options.force) {
			log(`Castro ${pkg.build} is already installed.`);
			await installVersionPlugins(layout, pkg, target, options);
		} else {
			if (problem && problem !== "missing") log(`The installed Castro ${pkg.build} does not start (${problem}).`);
			log(`Installing Castro ${pkg.build} from ${pkg.dir}`);
			await stageVersion(layout, pkg, target, options);
		}
		cleanStaging(layout);
		const previous = readCurrent(layout);
		makeCurrent(layout, pkg.build, previous === pkg.build ? readPrevious(layout) : previous);
		const reaching = await finishSwitch(layout, options);
		const rollback = readPrevious(layout);
		logToFile(
			"update",
			`installed ${pkg.build} from ${pkg.dir}; it is current${rollback ? `, and rollback returns to ${rollback}` : ""}`,
		);
		log(
			rollback
				? `Castro ${pkg.build} is now the current version; castro rollback returns to ${rollback}.`
				: `Castro ${pkg.build} is now the current version.`,
		);
		await tellOfOpenAgents(layout, pkg.build, log);
		if (reaching) log(reaching);
	});
}

/** Copies the package beside the installed versions, checks that it starts, then moves it into place. */
async function stageVersion(layout: InstallLayout, pkg: CastroPackage, target: string, options: InstallOptions) {
	const nodeName = await ensureRuntime(NODE, pkg.node, layout.nodeDir, layout.stagingDir, {
		...options.node,
		log: options.log,
	});
	const neovimName = await ensureRuntime(NEOVIM, pkg.neovim, layout.neovimDir, layout.stagingDir, {
		...options.neovim,
		log: options.log,
	});
	mkdirSync(layout.stagingDir, { recursive: true });
	const staging = mkdtempSync(join(layout.stagingDir, "version-"));
	const replaced = `${staging}.replaced`;
	try {
		// A clone where the file system can make one (APFS), and a copy elsewhere.
		cpSync(pkg.dir, staging, { recursive: true, mode: constants.COPYFILE_FICLONE });
		// Relative, so the link holds wherever ~/.castro is; staging/<x> and versions/<build> are as deep.
		symlinkSync(join("..", "..", NODE.dir, nodeName), join(staging, NODE.dir));
		symlinkSync(join("..", "..", NEOVIM.dir, neovimName), join(staging, NEOVIM.dir));
		const problem = startProblem(join(staging, "node", "bin", "node"), join(staging, "bin", "castro.js"), pkg.build);
		if (problem) throw new Error(`Castro ${pkg.build} does not start: ${problem}`);
		await installVersionPlugins(layout, pkg, staging, options);
		mkdirSync(layout.versionsDir, { recursive: true });
		// Reinstalling a build swaps the folder in two renames, so an agent running it only ever finds its files.
		if (existsSync(target)) renameSync(target, replaced);
		renameSync(staging, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
		rmSync(replaced, { recursive: true, force: true });
	}
}

/** Installs a version's Neovim plugins, with its own Neovim and Node, unless its plugin folder is there. */
function installVersionPlugins(layout: InstallLayout, pkg: CastroPackage, dir: string, options: InstallerOptions) {
	const installer = {
		neovim: join(dir, NEOVIM.dir, NEOVIM.program),
		node: join(dir, NODE.dir, NODE.program),
		configHome: dir,
		toolsDir: layout.toolsDir,
		log: options.log,
	};
	return installEditorPlugins(installer, join(layout.editorPluginsDir, pkg.editorPlugins), layout.stagingDir);
}

/** Makes the version that was current before the last update or rollback current again. */
export async function rollback(layout: InstallLayout, options: InstallerOptions): Promise<void> {
	await withInstallLock(layout, options.lockWaitMs, async () => {
		const current = readCurrent(layout);
		const previous = readPrevious(layout);
		if (!previous || !existsSync(versionDir(layout, previous))) {
			throw new Error("There is no earlier version of Castro to roll back to.");
		}
		const problem = versionProblem(layout, previous);
		if (problem) throw new Error(`Castro ${previous}, the version to roll back to, does not start: ${problem}`);
		makeCurrent(layout, previous, current);
		const reaching = await finishSwitch(layout, options);
		logToFile("update", current ? `rolled back from ${current} to ${previous}` : `made ${previous} current`);
		options.log(
			current
				? `Rolled back from Castro ${current} to ${previous}; castro rollback returns to ${current}.`
				: `Castro ${previous} is now the current version.`,
		);
		await tellOfOpenAgents(layout, previous, options.log);
		if (reaching) options.log(reaching);
	});
}

/**
 * What castro update and castro rollback say of the open agents that run a version other than the one now current,
 * which run it until they start again: with /restart, or by quitting and running castro where an agent has no
 * /restart.
 */
export function otherVersionAgents(records: readonly OpenSessionRecord[], current: string): string[] {
	const others = records.filter((record) => record.castro !== current);
	const restarting = others.filter((record) => record.restarts).length;
	const quitting = others.length - restarting;
	const lines: string[] = [];
	if (restarting === 1) {
		lines.push(`An open agent still runs another version; /restart in it starts it on Castro ${current}.`);
	} else if (restarting > 1) {
		lines.push(`${restarting} open agents still run another version; /restart in each starts it on Castro ${current}.`);
	}
	if (quitting === 1) {
		lines.push(
			`An open agent runs a version without /restart; quitting it and running castro starts it on Castro ${current}.`,
		);
	} else if (quitting > 1) {
		lines.push(
			`${quitting} open agents run versions without /restart; quitting each and running castro starts it on Castro ${current}.`,
		);
	}
	return lines;
}

async function tellOfOpenAgents(layout: InstallLayout, current: string, log: (line: string) => void): Promise<void> {
	await confirmOpenSessions(layout.home);
	for (const line of otherVersionAgents(openSessions(layout.home), current)) log(line);
}

/** What an interrupted install left behind. The caller holds the install lock. */
function cleanStaging(layout: InstallLayout): void {
	rmSync(layout.stagingDir, { recursive: true, force: true });
}

/** Why an installed version does not start as the launcher would start it, or undefined if it does. */
function versionProblem(layout: InstallLayout, build: string): string | undefined {
	return startProblem(versionNode(layout, build), join(versionDir(layout, build), "bin", "castro.js"), build);
}

/** Runs a version as the launcher would, and says why it failed or is not the build it should be. */
function startProblem(node: string, script: string, build: string): string | undefined {
	const result = spawnSync(node, [script, "--version"], { encoding: "utf8", timeout: 30_000 });
	const reported = /^castro (\S+)$/m.exec(result.stdout ?? "")?.[1];
	if (result.status === 0 && reported === build) return undefined;
	return result.error?.message ?? (result.stderr?.trim() || `it reported ${reported ?? "no version"}`);
}

function makeCurrent(layout: InstallLayout, current: string, previous: string | undefined): void {
	if (previous && previous !== current) writeFileAtomically(layout.previousFile, `${previous}\n`);
	else rmSync(layout.previousFile, { force: true });
	writeFileAtomically(layout.currentFile, `${current}\n`);
}

/**
 * What every switch of the current version ends with, returning what keeps castro from running from the PATH, which the
 * caller says last. The caller holds the install lock.
 */
async function finishSwitch(layout: InstallLayout, options: InstallerOptions): Promise<string | undefined> {
	writeLauncher(layout);
	const reaching = linkEntryPoint(layout, options);
	if (options.herdr) {
		const finding = await registerHerdrPlugin(layout, options.herdr);
		logToFile("update", finding.message);
		if (finding.fixed || !finding.ok) options.log(finding.message);
	}
	await runCurrentStep(layout, options);
	prune(layout, options.herdr && (await registeredVersion(layout, options.herdr)), options.env ?? process.env);
	return reaching;
}

/**
 * Has the version that became current write what changes with the version, such as its starter keymap, and install
 * your pi packages for its Node, relaying what it says as it says it. A version from before the current step writes its
 * keys alone, one from before the keymap nothing, and a failure fails no switch.
 */
async function runCurrentStep(layout: InstallLayout, options: InstallerOptions): Promise<void> {
	const current = readCurrent(layout);
	if (!current) return;
	let step: string[];
	try {
		const pkg = readCastroPackage(versionDir(layout, current));
		if (pkg.currentStep) step = [CURRENT_STEP_COMMAND];
		else if (pkg.writesKeys) step = [KEYS_STEP_COMMAND, "installed"];
		else return;
	} catch {
		return;
	}
	const script = join(versionDir(layout, current), "bin", "castro.js");
	const { status, stderr } = await new Promise<{ status: number | null; stderr: string }>((resolve) => {
		const child = spawn(versionNode(layout, current), [script, ...step], {
			env: { ...(options.env ?? process.env), HOME: layout.home },
			stdio: ["ignore", "pipe", "pipe"],
		});
		// Each line as it comes, since installing your packages for a new Node takes a while.
		let partial = "";
		let err = "";
		child.stdout.setEncoding("utf8").on("data", (data: string) => {
			const lines = (partial + data).split("\n");
			partial = lines.pop() ?? "";
			for (const line of lines.filter(Boolean)) options.log(line);
		});
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			err += data;
		});
		const finish = (result: { status: number | null; stderr: string }) => {
			if (partial) options.log(partial);
			partial = "";
			resolve(result);
		};
		child.once("error", (error) => finish({ status: null, stderr: error.message }));
		child.once("close", (code) => finish({ status: code, stderr: err }));
	});
	if (status !== 0) {
		options.log(`Castro ${current} could not finish becoming current: ${stderr.trim() || `it exited with ${status}`}`);
	}
}

function writeLauncher(layout: InstallLayout): void {
	mkdirSync(layout.binDir, { recursive: true });
	writeFileAtomically(layout.launcher, LAUNCHER);
	chmodSync(layout.launcher, 0o755);
}

/**
 * Links the launcher onto the PATH, without replacing a file there that is not Castro's, and returns what is still
 * needed for `castro` to reach it, if anything.
 */
function linkEntryPoint(layout: InstallLayout, options: InstallerOptions): string | undefined {
	const { entryPoint, launcher } = layout;
	const existing = linkTarget(entryPoint);
	if (existing === undefined) {
		mkdirSync(dirname(entryPoint), { recursive: true });
		symlinkSync(launcher, entryPoint);
	} else if (existing !== launcher) {
		return `${entryPoint} is not Castro's, so it was left as it is; Castro's launcher is ${launcher}.`;
	}
	const path = options.path ?? process.env.PATH ?? "";
	const entries = path.split(delimiter).filter(Boolean);
	const entryDir = dirname(entryPoint);
	if (!entries.includes(entryDir)) return `Add ${entryDir} to your PATH to run castro: export PATH="${entryDir}:$PATH"`;
	const first = entries.map((dir) => join(dir, "castro")).find(existsSync);
	if (first && first !== entryPoint) return `${first} comes before ${entryPoint} on your PATH, so castro runs it.`;
	return undefined;
}

/** Where a symlink points, the path itself for anything else, or undefined when nothing is there. */
function linkTarget(path: string): string | undefined {
	try {
		return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : path;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/**
 * Removes the versions that are neither current, the one to roll back to, the one herdr runs the plugin of, nor run by
 * a live agent or editor server, then every Node, Neovim, plugin folder, tool and pi package folder of yours no
 * remaining version uses (ADR-0022). A version that cannot be removed now is tried again on the next switch.
 */
function prune(layout: InstallLayout, herdrPluginVersion: string | undefined, env: NodeJS.ProcessEnv): void {
	const keep = new Set([
		readCurrent(layout),
		readPrevious(layout),
		herdrPluginVersion,
		...runningVersions(layout),
		// An editor server loads Neovim's runtime files, plugins and tools from its version long after it starts.
		...liveEditorServers(layout.home).map((record) => record.castro),
	]);
	for (const build of listDir(layout.versionsDir)) {
		if (keep.has(build)) continue;
		rmSync(versionDir(layout, build), { recursive: true, force: true, maxRetries: 2 });
		logToFile("update", `removed version ${build}, which nothing uses`);
	}
	pruneRuntime(layout, NODE, layout.nodeDir);
	pruneRuntime(layout, NEOVIM, layout.neovimDir);
	const majors = installedNodeMajors(layout);
	try {
		for (const name of majors ? prunePackageFolders(castroAgentDir(layout.home, env), majors) : []) {
			logToFile("update", `removed your pi package folder ${name}, whose Node no installed version runs`);
		}
	} catch (error) {
		logToFile("update", `removing your pi package folders of other Node versions failed: ${(error as Error).message}`);
	}
	const usedPlugins = new Set<string>();
	for (const build of listDir(layout.versionsDir)) {
		try {
			usedPlugins.add(readCastroPackage(versionDir(layout, build)).editorPlugins);
		} catch {}
	}
	for (const id of listDir(layout.editorPluginsDir)) {
		if (!usedPlugins.has(id)) {
			rmSync(join(layout.editorPluginsDir, id), { recursive: true, force: true, maxRetries: 2 });
		}
	}
	const lockfiles = listDir(layout.versionsDir).flatMap((build) => {
		try {
			return [readToolLockfile(versionDir(layout, build))];
		} catch {
			return [];
		}
	});
	pruneTools(layout.toolsDir, lockfiles, readAddedServers(layout.languageServers));
}

function pruneRuntime(layout: InstallLayout, runtime: Runtime, dir: string): void {
	const used = new Set<string>();
	for (const build of listDir(layout.versionsDir)) {
		try {
			used.add(basename(readlinkSync(join(versionDir(layout, build), runtime.dir))));
		} catch {}
	}
	for (const name of listDir(dir)) {
		if (!used.has(name)) rmSync(join(dir, name), { recursive: true, force: true, maxRetries: 2 });
	}
}

function listDir(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

// The launcher reads the current version on every start, so switching versions is one write to `current`, and runs
// it on its own Node by full path, never the PATH's (ADR-0016). It leaves the environment as it is: Castro's Node
// stays off the PATH of every command the agent runs. If the current version is incomplete, it runs the previous one,
// so castro rollback and castro update still work.
const LAUNCHER = `#!/bin/sh
# Castro's launcher, written by castro update and castro rollback; edits to it are lost on the next one.
# It runs the current version of Castro on that version's own Node (docs/adr/0016-castro-runs-on-its-own-pinned-node.md).
case "$0" in
  */*) castro_launcher=$0 ;;
  *) castro_launcher=$(command -v "$0") || exit 127 ;;
esac
while [ -L "$castro_launcher" ]; do
  castro_link=$(readlink "$castro_launcher") || exit 1
  case "$castro_link" in
    /*) castro_launcher=$castro_link ;;
    *) castro_launcher=\${castro_launcher%/*}/$castro_link ;;
  esac
done
castro_root=\${castro_launcher%/*}
castro_root=\${castro_root%/*}

# Succeeds, setting castro_version, if the file names a complete installed version.
castro_find_version() {
  IFS= read -r castro_build 2>/dev/null < "$castro_root/$1" || return 1
  case "$castro_build" in
    ""|[!0-9A-Za-z]*|*[!0-9A-Za-z.+_-]*) return 1 ;;
  esac
  castro_version=$castro_root/versions/$castro_build
  [ -x "$castro_version/node/bin/node" ] && [ -f "$castro_version/bin/castro.js" ]
}

if ! castro_find_version current; then
  if ! castro_find_version previous; then
    printf 'castro: no complete version is installed in %s\\n' "$castro_root" >&2
    exit 1
  fi
  printf 'castro: the current version in %s is incomplete, so this runs %s; castro rollback makes that current\\n' "$castro_root" "$castro_build" >&2
fi
exec "$castro_version/node/bin/node" "$castro_version/bin/castro.js" "$@"
`;

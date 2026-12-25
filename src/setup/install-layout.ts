// Where installed versions of Castro live (ADR-0004, ADR-0016):
//   ~/.castro/install/
//     versions/<build>/        a built Castro package, with a link to each runtime it runs, `node`, `ripgrep` and `fd`
//     node/<version>-<platform>/  a Node from nodejs.org, shared by the versions that run on it, and as it, from their
//     ripgrep/, fd/            GitHub releases, the ripgrep and the fd pi searches with
//     bin/castro               the launcher
//     current, previous        the build id of the current version, and of the one castro rollback returns to
//     running/<pid>            the version each running castro loads pi's files from, so pruning keeps it
//     staging/                 versions and runtimes being installed
//     update.lock              held by castro update and castro rollback
//     sigstore/                Sigstore's trust root, which castro update checks releases against, as TUF keeps it
//     release-check.json       what the last check for a newer release found, and when
//   ~/.local/bin/castro        links to the launcher, so `castro` is on the PATH
// The launcher's contract with every version is `current`, versions/<build>/node/bin/node and
// versions/<build>/bin/castro.js, so any version's launcher starts any other version.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Runtime } from "./runtimes.ts";

/** A build id names a folder and is read by the launcher's shell, so it keeps to the characters versions use. */
export const BUILD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

export interface InstallLayout {
	/** The home folder it is in. */
	home: string;
	root: string;
	versionsDir: string;
	binDir: string;
	launcher: string;
	currentFile: string;
	previousFile: string;
	runningDir: string;
	stagingDir: string;
	lockFile: string;
	/** Sigstore's trust root, as its TUF client keeps it. */
	sigstoreDir: string;
	/** What the last check for a newer release found, and when. */
	releaseCheck: string;
	/** The link on the PATH. */
	entryPoint: string;
}

export function installLayout(home: string = homedir()): InstallLayout {
	const root = join(home, ".castro", "install");
	const binDir = join(root, "bin");
	return {
		home,
		root,
		versionsDir: join(root, "versions"),
		binDir,
		launcher: join(binDir, "castro"),
		currentFile: join(root, "current"),
		previousFile: join(root, "previous"),
		runningDir: join(root, "running"),
		stagingDir: join(root, "staging"),
		lockFile: join(root, "update.lock"),
		sigstoreDir: join(root, "sigstore"),
		releaseCheck: join(root, "release-check.json"),
		entryPoint: join(home, ".local", "bin", "castro"),
	};
}

export function versionDir(layout: InstallLayout, build: string): string {
	return join(layout.versionsDir, build);
}

/** The Node a version runs on, through its `node` link. */
export function versionNode(layout: InstallLayout, build: string): string {
	return join(versionDir(layout, build), "node", "bin", "node");
}

/** Where the installed builds of a runtime are, each in a folder of its version and platform. */
export function runtimeDir(layout: InstallLayout, runtime: Runtime): string {
	return join(layout.root, runtime.dir);
}

export function readCurrent(layout: InstallLayout): string | undefined {
	return readBuildFile(layout.currentFile);
}

export function readPrevious(layout: InstallLayout): string | undefined {
	return readBuildFile(layout.previousFile);
}

function readBuildFile(path: string): string | undefined {
	let build: string;
	try {
		build = readFileSync(path, "utf8").trim();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	if (!BUILD_ID_PATTERN.test(build)) throw new Error(`${path} names no valid version: ${build}`);
	return build;
}

// Where installed versions of Castro live (ADR-0004, ADR-0016, ADR-0017):
//   ~/.castro/install/
//     versions/<build>/        a built Castro package, with `node` linking to the Node it runs on and `neovim` to the
//                              Neovim it runs
//     node/<version>-<platform>/  a Node from nodejs.org, shared by the versions that run on it
//     neovim/<version>-<platform>/  a Neovim from its GitHub releases, shared by the versions that run it
//     nvim-plugins/<id>/       Neovim plugins for one plugin lockfile, shared by the versions with that lockfile
//     bin/castro               the launcher
//     current, previous        the build id of the current version, and of the one castro rollback returns to
//     running/<pid>            the version each running castro loads pi's files from, so pruning keeps it
//     staging/                 versions and runtimes being installed
//     update.lock              held by castro update and castro rollback
//     sigstore/                Sigstore's trust root, which castro update checks releases against, as TUF keeps it
//     release-check.json       what the last check for a newer release found, and when
//   ~/.local/bin/castro        links to the launcher, so `castro` is on the PATH
//   ~/.castro/tools/<name>@<version>+<hash>/  a tool Castro configures, shared by the versions that pin it (ADR-0018)
//   ~/.castro/tools/mason/<package>@<version>/  a language server you added, in a mason root of its own
//   ~/.castro/tools/mason-registry/<tag>/       the mason registry release a version pins
//   ~/.castro/language-servers.json             the language servers you added
// The launcher's contract with every version is `current`, versions/<build>/node/bin/node and
// versions/<build>/bin/castro.js, so any version's launcher starts any other version.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** A build id names a folder and is read by the launcher's shell, so it keeps to the characters versions use. */
export const BUILD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

export interface InstallLayout {
	/** The home folder it is in. */
	home: string;
	root: string;
	versionsDir: string;
	nodeDir: string;
	neovimDir: string;
	editorPluginsDir: string;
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
	toolsDir: string;
	languageServers: string;
}

export function installLayout(home: string = homedir()): InstallLayout {
	const root = join(home, ".castro", "install");
	const binDir = join(root, "bin");
	return {
		home,
		root,
		versionsDir: join(root, "versions"),
		nodeDir: join(root, "node"),
		neovimDir: join(root, "neovim"),
		editorPluginsDir: join(root, "nvim-plugins"),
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
		toolsDir: join(home, ".castro", "tools"),
		languageServers: join(home, ".castro", "language-servers.json"),
	};
}

export function versionDir(layout: InstallLayout, build: string): string {
	return join(layout.versionsDir, build);
}

/** The Node a version runs on, through its `node` link. */
export function versionNode(layout: InstallLayout, build: string): string {
	return join(versionDir(layout, build), "node", "bin", "node");
}

/** The Neovim a version runs, through its `neovim` link. */
export function versionNeovim(layout: InstallLayout, build: string): string {
	return join(versionDir(layout, build), "neovim", "bin", "nvim");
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

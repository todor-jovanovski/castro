// Where installed versions of Castro live (ADR-0004, ADR-0016):
//   ~/.castro/install/
//     versions/<build>/        a built Castro package, with `node` linking to the Node it runs on
//     node/<version>-<platform>/  a Node from nodejs.org, shared by the versions that run on it
//     bin/castro               the launcher
//     current, previous        the build id of the current version, and of the one castro rollback returns to
//     running/<pid>            the version each running castro loads pi's files from, so pruning keeps it
//     staging/                 versions and Node being installed
//     update.lock              held by castro update and castro rollback
//   ~/.local/bin/castro        links to the launcher, so `castro` is on the PATH
// The launcher's contract with every version is `current`, versions/<build>/node/bin/node and
// versions/<build>/bin/castro.js, so any version's launcher starts any other version.
import { homedir } from "node:os";
import { join } from "node:path";

export interface InstallLayout {
	root: string;
	versionsDir: string;
	nodeDir: string;
	binDir: string;
	launcher: string;
	currentFile: string;
	previousFile: string;
	runningDir: string;
	stagingDir: string;
	lockFile: string;
	/** The link on the PATH. */
	entryPoint: string;
}

export function installLayout(home: string = homedir()): InstallLayout {
	const root = join(home, ".castro", "install");
	const binDir = join(root, "bin");
	return {
		root,
		versionsDir: join(root, "versions"),
		nodeDir: join(root, "node"),
		binDir,
		launcher: join(binDir, "castro"),
		currentFile: join(root, "current"),
		previousFile: join(root, "previous"),
		runningDir: join(root, "running"),
		stagingDir: join(root, "staging"),
		lockFile: join(root, "update.lock"),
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

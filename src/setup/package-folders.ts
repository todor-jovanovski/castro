// pi installs your packages into folders it names npm and git in Castro's folder, and a project's into the same names
// in its .castro folder, building their compiled parts for the Node that installs them. So each Node major version
// that installed versions of Castro run on has package folders of its own (ADR-0022): Node 24's keep pi's names, which
// every version of Castro used before, and another's add its major version, as npm-node26 does. The folders of a
// major version no installed version runs any more are removed.
import { readdirSync, readlinkSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { type InstallLayout, versionDir } from "./install-layout.ts";
import { NODE } from "./runtimes.ts";

/** The Node major version whose package folders keep pi's names, since every version of Castro ran on it before. */
const NODE_MAJOR_WITH_PI_NAMES = 24;

const PACKAGE_FOLDER = /^(?:npm|git)(?:-node(\d+))?$/;

/** The major version of a Node version such as 26.14.0, this process's by default. */
export function nodeMajor(version: string = process.versions.node): number {
	return Number.parseInt(version, 10);
}

/** What a Node major version's package folders add to pi's names: nothing for Node 24, -node<major> for another. */
export function packageFolderSuffix(major: number): string {
	return major === NODE_MAJOR_WITH_PI_NAMES ? "" : `-node${major}`;
}

/** The Node major version a package folder such as npm or git-node26 belongs to, or undefined for any other folder. */
export function packageFolderMajor(name: string): number | undefined {
	const match = PACKAGE_FOLDER.exec(name);
	if (!match) return undefined;
	return match[1] === undefined ? NODE_MAJOR_WITH_PI_NAMES : Number(match[1]);
}

/**
 * The Node major versions the installed versions run on, from the Node each one links to, or undefined when that
 * cannot be told for every one of them, so nothing is removed on a guess.
 */
export function installedNodeMajors(layout: InstallLayout): Set<number> | undefined {
	let builds: string[];
	try {
		builds = readdirSync(layout.versionsDir);
	} catch {
		return undefined;
	}
	const majors = new Set<number>();
	for (const build of builds) {
		let node: string;
		try {
			node = basename(readlinkSync(join(versionDir(layout, build), NODE.dir)));
		} catch {
			return undefined;
		}
		const major = nodeMajor(node);
		if (Number.isNaN(major)) return undefined;
		majors.add(major);
	}
	return majors.size > 0 ? majors : undefined;
}

/** Removes the package folders in dir of the Node major versions not in majors, and returns their names. */
export function prunePackageFolders(dir: string, majors: ReadonlySet<number>): string[] {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	const unused = names.filter((name) => {
		const major = packageFolderMajor(name);
		return major !== undefined && !majors.has(major);
	});
	for (const name of unused) rmSync(join(dir, name), { recursive: true, force: true, maxRetries: 2 });
	return unused;
}

// pi installs your packages into folders it names npm and git in Castro's folder, and a project's into the same names
// in its .castro folder, building their compiled parts for the Node that installs them. So each Node major version
// that installed versions of Castro run on has package folders of its own (ADR-0022): Node 24's keep pi's names, which
// every version of Castro used before, and another's add its major version, as npm-node26 does.

/** The Node major version whose package folders keep pi's names, since every version of Castro ran on it before. */
const NODE_MAJOR_WITH_PI_NAMES = 24;

/** The major version of a Node version such as 26.14.0, this process's by default. */
export function nodeMajor(version: string = process.versions.node): number {
	return Number.parseInt(version, 10);
}

/** What a Node major version's package folders add to pi's names: nothing for Node 24, -node<major> for another. */
export function packageFolderSuffix(major: number): string {
	return major === NODE_MAJOR_WITH_PI_NAMES ? "" : `-node${major}`;
}

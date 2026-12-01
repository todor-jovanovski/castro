// Castro's versions are major.minor.patch, as in 0.2.0; a local build adds what follows a +, which ordering ignores, so
// a local build counts as its version.

/** The version a build id or tag names, as [major, minor, patch], or undefined when it names none. */
export function parseVersion(text: string): [number, number, number] | undefined {
	const match = /^v?(\d+)\.(\d+)\.(\d+)(\+[0-9A-Za-z.+_-]*)?$/.exec(text);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Below zero when a is older than b, zero when they name one version, above zero when a is newer. */
export function compareVersions(a: string, b: string): number {
	const left = parseVersion(a);
	const right = parseVersion(b);
	if (!left || !right) throw new Error(`Cannot compare the versions ${a} and ${b}`);
	for (let index = 0; index < 3; index++) {
		const difference = (left[index] ?? 0) - (right[index] ?? 0);
		if (difference !== 0) return difference;
	}
	return 0;
}

/** The version after this one, for a patch, minor or major release. */
export function bumpVersion(version: string, part: "patch" | "minor" | "major"): string {
	const parsed = parseVersion(version);
	if (!parsed) throw new Error(`${version} is not a version`);
	const [major, minor, patch] = parsed;
	if (part === "major") return `${major + 1}.0.0`;
	if (part === "minor") return `${major}.${minor + 1}.0`;
	return `${major}.${minor}.${patch + 1}`;
}

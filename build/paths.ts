import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export const repoDir = resolve(import.meta.dirname, "..");
export const castroSourceDir = join(repoDir, "src");
/** The build's work folder: pi's installed packages and the patched build script, kept between builds. */
export const workDir = join(repoDir, ".build");
/** Castro's package, as the build lays it out. */
export const packageDir = join(repoDir, "dist", "castro");

export function isInside(path: string, dir: string): boolean {
	const fromDir = relative(dir, path);
	return fromDir !== "" && !fromDir.startsWith("..") && !isAbsolute(fromDir);
}

/** The package a bare import specifier names, such as `@scope/name` for `@scope/name/sub/path`. */
export function packageName(specifier: string): string {
	const parts = specifier.split("/");
	return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/");
}

/** The version in a package folder's package.json, or undefined if there is no package there. */
export function readPackageVersion(dir: string): string | undefined {
	try {
		return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string }).version;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

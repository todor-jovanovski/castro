// vitest global setup: copies the built package outside the repository, so the tests run what ships and nothing
// resolves from the repository's own node_modules. A package older than what goes into it is built again first, so a
// test never runs yesterday's code: npm run check builds anyway, and a bare vitest run after a change would not.
import { spawnSync } from "node:child_process";
import { constants, cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { TestProject } from "vitest/node";
import { withBuildLock } from "../../build/lock.ts";
import { packageDir, repoDir } from "../../build/paths.ts";

declare module "vitest" {
	export interface ProvidedContext {
		castroPackage: string;
	}
}

/** What goes into the package: the folders the build reads, and the manifest and lockfile beside them. */
const SOURCE_DIRS = ["src", "nvim", "debugger", "herdr-plugin", "build"];
const SOURCE_FILES = ["package.json", "package-lock.json"];

/** The source file changed last, tests left out, which never go into the package. */
function newestSource(): { path: string; changed: number } {
	let newest = { path: "", changed: 0 };
	const consider = (path: string) => {
		const changed = statSync(path).mtimeMs;
		if (changed > newest.changed) newest = { path, changed };
	};
	for (const dir of SOURCE_DIRS) {
		const root = join(repoDir, dir);
		if (!existsSync(root)) continue;
		for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
			if (entry.isFile() && !entry.name.includes(".test.")) consider(join(entry.parentPath, entry.name));
		}
	}
	for (const file of SOURCE_FILES) consider(join(repoDir, file));
	return newest;
}

/** Why the package needs building before the tests, if it does. */
function staleness(): string | undefined {
	const manifest = join(packageDir, "package.json");
	if (!existsSync(join(packageDir, "bin", "castro.js")) || !existsSync(manifest)) return "dist/castro is missing";
	const source = newestSource();
	if (source.changed <= statSync(manifest).mtimeMs) return undefined;
	return `${relative(repoDir, source.path)} changed after dist/castro was built`;
}

export default async function setup(project: TestProject): Promise<() => void> {
	const stale = staleness();
	if (stale) {
		console.log(`${stale}; building it before the tests.`);
		const build = spawnSync(process.execPath, [join(repoDir, "build", "build.ts")], { cwd: repoDir, stdio: "inherit" });
		if (build.status !== 0) throw new Error(`${stale}, and building it failed; run npm run build to see why`);
	}
	const root = realpathSync(mkdtempSync(join(tmpdir(), "castro-package-")));
	await withBuildLock(() => {
		// A clone where the file system can make one (APFS), and a copy elsewhere.
		cpSync(packageDir, join(root, "castro"), { recursive: true, mode: constants.COPYFILE_FICLONE });
	});
	project.provide("castroPackage", join(root, "castro"));
	return () => rmSync(root, { recursive: true, force: true });
}

// vitest global setup: copies the built package outside the repository, so the tests run what ships and nothing
// resolves from the repository's own node_modules.
import { constants, cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { withBuildLock } from "../../build/lock.ts";
import { packageDir } from "../../build/paths.ts";

declare module "vitest" {
	export interface ProvidedContext {
		castroPackage: string;
	}
}

export default async function setup(project: TestProject): Promise<() => void> {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "castro-package-")));
	await withBuildLock(() => {
		if (!existsSync(join(packageDir, "bin", "castro.js"))) {
			throw new Error("dist/castro is missing; run npm run build first");
		}
		// A clone where the file system can make one (APFS), and a copy elsewhere.
		cpSync(packageDir, join(root, "castro"), { recursive: true, mode: constants.COPYFILE_FICLONE });
	});
	project.provide("castroPackage", join(root, "castro"));
	return () => rmSync(root, { recursive: true, force: true });
}

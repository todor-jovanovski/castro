import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { workDir } from "./paths.ts";

/**
 * Runs fn holding the build's lock, so two builds, or a build and the tests' copy of the package, never overlap:
 * the pre-commit hook builds while you may be running tests of your own.
 */
export async function withBuildLock<T>(fn: () => T | Promise<T>): Promise<T> {
	mkdirSync(workDir, { recursive: true });
	const release = await lock(workDir, {
		lockfilePath: join(workDir, "build.lock"),
		// A first build installs pi's packages, which can take minutes on a slow network.
		retries: { retries: 1200, minTimeout: 100, maxTimeout: 250 },
	});
	try {
		return await fn();
	} finally {
		await release();
	}
}

// The lock a project's tasks and ideas are changed under, since several agents and your commands may change them at
// once: each change reads, changes and writes a file whole while holding it, so none is lost.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { lock } from "proper-lockfile";

const RETRY_MS = 50;
const WAIT_MS = 10_000;

/** Runs fn holding the lock of a folder, as of tasks, ideas or a run, creating the folder if needed. */
export async function withLock<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
	mkdirSync(dir, { recursive: true });
	let release: () => Promise<void>;
	try {
		release = await lock(dir, {
			lockfilePath: join(dir, ".lock"),
			realpath: false,
			stale: 10_000,
			retries: { retries: WAIT_MS / RETRY_MS, minTimeout: RETRY_MS, maxTimeout: RETRY_MS },
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOCKED")
			throw new Error(`Another agent has held the lock of ${dir} for over ${WAIT_MS / 1000} s; try again`);
		throw error;
	}
	try {
		return await fn();
	} finally {
		await release().catch(() => undefined);
	}
}

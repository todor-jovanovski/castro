// The install lock, held by castro update and castro rollback while they switch versions.
import { mkdirSync } from "node:fs";
import { lock } from "proper-lockfile";
import type { InstallLayout } from "./install-layout.ts";

/** How long to wait for another castro update or castro rollback to finish. */
const WAIT_MS = 10_000;
/** How often to try for the lock meanwhile. */
const RETRY_MS = 200;

/** Holds the install lock while fn runs, or throws if another castro update or castro rollback holds it. */
export async function withInstallLock(
	layout: InstallLayout,
	waitMs: number = WAIT_MS,
	fn: () => Promise<void>,
): Promise<void> {
	mkdirSync(layout.root, { recursive: true });
	const release = await lock(layout.root, {
		lockfilePath: layout.lockFile,
		// proper-lockfile keeps a lock fresh from the event loop, which the copy, extraction and checks block for
		// seconds; another update must not take a lock that is only that old.
		stale: 120_000,
		retries: { retries: Math.ceil(waitMs / RETRY_MS), minTimeout: RETRY_MS, maxTimeout: RETRY_MS },
	}).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ELOCKED") throw error;
		throw new Error("Another castro update or castro rollback is running; try again once it has finished.");
	});
	try {
		await fn();
	} finally {
		await release();
	}
}

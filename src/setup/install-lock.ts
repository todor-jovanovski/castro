// The install lock, held by castro update and castro rollback while they switch versions, and by anything that must
// not see a switch half done, such as the check of herdr's plugin registration, which holds it for a moment.
import { existsSync, mkdirSync } from "node:fs";
import { lock } from "proper-lockfile";
import type { InstallLayout } from "./install-layout.ts";

/** How long to wait for the install lock, long enough for a check that holds it but not for a switch. */
export const INSTALL_LOCK_WAIT_MS = 10_000;

/** How often to try for the install lock while another castro holds it. */
const RETRY_MS = 200;

/** Holds the install lock while fn runs, or throws if another castro update or castro rollback holds it. */
export async function withInstallLock(
	layout: InstallLayout,
	waitMs: number | undefined,
	fn: () => Promise<void>,
): Promise<void> {
	mkdirSync(layout.root, { recursive: true });
	const release = await takeLock(layout, waitMs ?? INSTALL_LOCK_WAIT_MS);
	if (!release) throw new Error("Another castro update or castro rollback is running; try again once it has finished.");
	try {
		await fn();
	} finally {
		await release();
	}
}

/**
 * Runs fn holding the install lock, or not at all while castro update or castro rollback holds it, which then does
 * what fn would; undefined if it did not run. Without an install there is no switch to wait for.
 */
export async function unlessSwitching<T>(
	layout: InstallLayout,
	fn: () => Promise<T>,
	waitMs = INSTALL_LOCK_WAIT_MS,
): Promise<T | undefined> {
	if (!existsSync(layout.root)) return fn();
	const release = await takeLock(layout, waitMs);
	if (!release) return undefined;
	try {
		return await fn();
	} finally {
		await release();
	}
}

async function takeLock(layout: InstallLayout, waitMs: number): Promise<(() => Promise<void>) | undefined> {
	try {
		return await lock(layout.root, {
			lockfilePath: layout.lockFile,
			// proper-lockfile keeps a lock fresh from the event loop, which the copy, extraction and checks block for
			// seconds; another update must not take a lock that is only that old.
			stale: 120_000,
			retries: { retries: Math.ceil(waitMs / RETRY_MS), minTimeout: RETRY_MS, maxTimeout: RETRY_MS },
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOCKED") return undefined;
		throw error;
	}
}

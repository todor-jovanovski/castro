// The install lock, held by castro update and castro rollback while they switch versions, and by anything that must
// not see a switch half done, such as the check of herdr's plugin registration.
import { existsSync, mkdirSync } from "node:fs";
import { lock } from "proper-lockfile";
import type { InstallLayout } from "./install-layout.ts";

/** Holds the install lock while fn runs, or throws if another castro update or castro rollback holds it. */
export async function withInstallLock(layout: InstallLayout, fn: () => Promise<void>): Promise<void> {
	mkdirSync(layout.root, { recursive: true });
	const release = await takeLock(layout);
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
export async function unlessSwitching<T>(layout: InstallLayout, fn: () => Promise<T>): Promise<T | undefined> {
	if (!existsSync(layout.root)) return fn();
	const release = await takeLock(layout);
	if (!release) return undefined;
	try {
		return await fn();
	} finally {
		await release();
	}
}

async function takeLock(layout: InstallLayout): Promise<(() => Promise<void>) | undefined> {
	try {
		// proper-lockfile keeps a lock fresh from the event loop, which the copy, extraction and checks block for
		// seconds; another update must not take a lock that is only that old.
		return await lock(layout.root, { lockfilePath: layout.lockFile, stale: 120_000 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOCKED") return undefined;
		throw error;
	}
}

// Where Castro's sockets go: beside the files they belong to in ~/.castro, or, where a long home folder would take a
// socket's path past macOS's limit, in a folder under /tmp that only you can open.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";

/** macOS's limit on a socket's path, less its terminating zero. */
export const MAX_SOCKET_PATH = 103;

/** The folder for sockets whose path would be too long in your home folder. */
export function shortSocketDir(): string {
	return `/tmp/castro-${userInfo().uid}`;
}

/** A socket's path in a folder, or in the short socket folder when it would be too long there. */
export function socketPath(dir: string, name: string): string {
	const path = join(dir, name);
	return path.length > MAX_SOCKET_PATH ? join(shortSocketDir(), name) : path;
}

/**
 * The folder where processes meet the debugger, as Castro's Python hook does (debugger/python/sitecustomize.py), whose
 * requests make them load code, so only you can open it: CASTRO_DEBUG_DIR, as tests set it, or one in the short socket
 * folder. Created as it is asked for; one that is not yours alone is refused.
 */
export function debugMeetingDir(env: NodeJS.ProcessEnv = process.env): string {
	const dir = env.CASTRO_DEBUG_DIR || join(shortSocketDir(), "debug");
	if (!env.CASTRO_DEBUG_DIR) ensureSocketDir(dirname(dir));
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const owner = spawnSync("/usr/bin/stat", ["-f", "%u %Lp", dir], { encoding: "utf8" }).stdout.trim();
	if (owner !== `${userInfo().uid} 700`)
		throw new Error(`${dir} is not a folder only you can open, so the debugger does not use it`);
	return dir;
}

/** Creates a socket's folder for this user alone; the one under /tmp is checked to be this user's own. */
export function ensureSocketDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (!dir.startsWith("/tmp/")) return;
	const owner = spawnSync("/usr/bin/stat", ["-f", "%u %Lp", dir], { encoding: "utf8" }).stdout.trim();
	if (owner !== `${userInfo().uid} 700`)
		throw new Error(`${dir} is not a folder only you can open, so Castro does not use it`);
}

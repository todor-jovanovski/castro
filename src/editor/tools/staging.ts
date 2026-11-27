// Installs into ~/.castro/tools build in a staging folder there and move what they built into place, so a folder there
// is always a complete install. A staging folder is named after the process that made it, so the one an install
// killed midway leaves behind is found and removed by the next prune.
import { mkdtempSync, statSync } from "node:fs";
import { join } from "node:path";

const PREFIX = ".staging-";
/** How old a staging folder of an earlier Castro, which records no process, must be to count as left behind. */
const UNOWNED_AGE_MS = 24 * 60 * 60 * 1000;

/** A new staging folder in toolsDir, owned by this process. */
export function makeStagingFolder(toolsDir: string): string {
	return mkdtempSync(join(toolsDir, `${PREFIX}${process.pid}-`));
}

export const isStagingFolder = (entry: string) => entry.startsWith(PREFIX);

/** Whether a staging folder in toolsDir was left behind by an install that no longer runs. */
export function isAbandonedStagingFolder(toolsDir: string, entry: string): boolean {
	const owner = /^\.staging-(\d+)-/.exec(entry)?.[1];
	if (owner) return !isRunning(Number(owner));
	try {
		return Date.now() - statSync(join(toolsDir, entry)).mtimeMs > UNOWNED_AGE_MS;
	} catch {
		return false;
	}
}

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

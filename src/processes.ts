// What macOS says about processes. Castro records the pids of its agents, and pids are reused, so it checks what a pid
// runs before trusting one it recorded.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Whether a process with this pid exists, whoever it belongs to. */
export function processExists(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * A folder of a process's own under a root, as under the temporary folder for what an agent keeps while it runs, once
 * the folders there of processes that are gone, as one that crashed left behind, are removed.
 */
export function processFolder(root: string, pid = process.pid): string {
	try {
		for (const name of readdirSync(root)) {
			const other = Number(name);
			if (Number.isInteger(other) && other !== pid && !processExists(other)) {
				rmSync(join(root, name), { recursive: true, force: true });
			}
		}
	} catch {
		// None yet.
	}
	return join(root, String(pid));
}

/** The command a process runs, as ps names it, which is its title if it set one; undefined if it is gone. */
export function processCommand(pid: number): string | undefined {
	return spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() || undefined;
}

/** Tells whether a process runs from a folder, by the command lines of all that run now; it does when ps fails. */
export function runningFrom(): (folder: string) => boolean {
	const options = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 } as const;
	const commands = spawnSync("/bin/ps", ["-axo", "command="], options).stdout;
	return (folder) => !commands || commands.includes(`${folder}/`);
}

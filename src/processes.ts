// What macOS says about a process by its pid. Castro records the pids of its agents, editors and editor servers, and
// pids are reused, so it checks what a pid runs, and when it started, before trusting one it recorded.
import { spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, rmSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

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

/**
 * Whether a process started no later than a time, in milliseconds since the epoch, as one that wrote a record then
 * did; one whose start ps cannot give counts as having started then.
 */
export function startedBy(pid: number, time: number): boolean {
	const started = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
		encoding: "utf8",
		env: { ...process.env, LC_ALL: "C" },
	}).stdout?.trim();
	const startedAt = started ? Date.parse(started) : Number.NaN;
	// ps gives whole seconds.
	return Number.isNaN(startedAt) || startedAt <= time + 1000;
}

/** Where a command is: itself if it names a path, else the first executable of that name on the PATH. */
export function findExecutable(command: string, path: string | undefined): string | undefined {
	const candidates = command.includes("/")
		? [command]
		: (path ?? "")
				.split(delimiter)
				.filter(Boolean)
				.map((dir) => join(dir, command));
	return candidates.find((candidate) => {
		try {
			accessSync(candidate, constants.X_OK);
			return statSync(candidate).isFile();
		} catch {
			return false;
		}
	});
}

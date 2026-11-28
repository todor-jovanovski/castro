// What macOS says about a process by its pid. Castro records the pids of its agents, editors and editor servers, and
// pids are reused, so it checks what a pid runs, and when it started, before trusting one it recorded.
import { spawnSync } from "node:child_process";

/** Whether a process with this pid exists, whoever it belongs to. */
export function processExists(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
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

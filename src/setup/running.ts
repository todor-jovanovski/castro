// Agents load pi's files lazily, such as a login flow or a worker, long after they start, so a version must stay
// installed while an agent runs from it. Each castro that loads pi from an installed version records its version
// under running/<pid>, and pruning keeps every version a live castro recorded.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { type InstallLayout, installLayout } from "./install-layout.ts";

/** The process title every castro sets, by which a recorded pid is told from an unrelated process that reused it. */
export const PROCESS_TITLE = "castro";

/** The installed version this process runs, from the path of the castro.js it was started with. */
export function installedVersionOfThisProcess(layout: InstallLayout = installLayout()): string | undefined {
	const script = process.argv[1];
	if (!script) return undefined;
	let path: string;
	try {
		path = realpathSync(script);
	} catch {
		return undefined;
	}
	let versionsDir: string;
	try {
		versionsDir = realpathSync(layout.versionsDir);
	} catch {
		return undefined;
	}
	const [build, ...rest] = relative(versionsDir, path).split(sep);
	return build && build !== ".." && rest.join("/") === "bin/castro.js" ? build : undefined;
}

let recorded = false;

/** Records this process as running its installed version, until it exits; once, however often it is called. */
export function recordRunningVersion(layout: InstallLayout = installLayout()): void {
	if (recorded) return;
	recorded = true;
	const build = installedVersionOfThisProcess(layout);
	if (!build) return;
	const record = join(layout.runningDir, String(process.pid));
	try {
		mkdirSync(layout.runningDir, { recursive: true });
		writeFileSync(record, `${build}\n`);
	} catch {
		// Without the record, an update may prune this version while it runs; that is no reason not to start.
		return;
	}
	process.once("exit", () => rmSync(record, { force: true }));
}

/** The versions live agents run, forgetting the records of agents that are gone. */
export function runningVersions(layout: InstallLayout): Set<string> {
	const versions = new Set<string>();
	let entries: string[];
	try {
		entries = readdirSync(layout.runningDir);
	} catch {
		return versions;
	}
	for (const entry of entries) {
		const record = join(layout.runningDir, entry);
		const pid = Number(entry);
		if (!Number.isSafeInteger(pid) || pid <= 0 || !isRunningCastro(pid)) {
			rmSync(record, { force: true });
			continue;
		}
		try {
			versions.add(readFileSync(record, "utf8").trim());
		} catch {}
	}
	return versions;
}

function isRunningCastro(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
	}
	const command = spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" });
	return command.stdout?.trim() === PROCESS_TITLE;
}

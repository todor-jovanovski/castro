// Agents load pi's files lazily, such as a login flow or a worker, long after they start, so a version must stay
// installed while an agent runs from it. Each castro that loads pi from an installed version records its version
// under running/<pid>, and pruning keeps every version a live castro recorded.
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { processCommand, processExists, startedBy } from "../processes.ts";
import { type InstallLayout, installLayout } from "./install-layout.ts";

/** The process title every castro sets, by which a recorded pid is told from an unrelated process that reused it. */
export const PROCESS_TITLE = "castro";

/** The installed version this process runs, from the path of the castro.js it was started with. */
export function installedVersionOfThisProcess(
	layout: InstallLayout = installLayout(),
	script: string | undefined = process.argv[1],
): string | undefined {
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

/**
 * Whether a pid is a live castro, rather than gone or another program that reused it, and one that started no later
 * than a time, if given, as the one that wrote a record then did.
 */
export function isRunningCastro(pid: number, recordedAt?: number): boolean {
	if (!processExists(pid) || processCommand(pid) !== PROCESS_TITLE) return false;
	return recordedAt === undefined || startedBy(pid, recordedAt);
}

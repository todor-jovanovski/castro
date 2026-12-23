// Runs (CONTEXT.md): started run configurations, each in its own pane beside its workspace's other runs, outliving the
// agent that started them (docs/phase-4-plan.md's step 1). Starting, restarting and stopping one writes what it asks
// into the run's folder and signals the run wrapper in its pane, or opens the pane; any agent in the herdr workspace
// sees, starts and stops the same runs, and the restart shortcut does as an agent's restart does.
import { closeSync, fstatSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { plainOutput } from "../background/describe.ts";
import { withLock } from "../tasks/lock.ts";
import type { RunConfiguration } from "./configuration.ts";
import type { RunPanes } from "./panes.ts";
import {
	liveRecord,
	liveRecords,
	newRequest,
	PLACE_FILE,
	placeDir,
	RECORD_FILE,
	REQUEST_FILE,
	type RequestedBy,
	type RunRecord,
	type RunRequest,
	type RunSpec,
	type RunsPlace,
	readJson,
	runDir,
	runsRoot,
	SPEC_FILE,
	writeJson,
} from "./records.ts";
import { RUN_DIR_VARIABLE } from "./wrapper.ts";

/** How long a run's wrapper has to take a request before the request fails. */
const TAKE_REQUEST_MS = 15_000;
const POLL_MS = 100;

export interface RunsContext {
	/** Where the environment shows runs. */
	panes: RunPanes;
	place: RunsPlace;
	/** The environment a run's pane opens with: that of the agent's commands. */
	env: NodeJS.ProcessEnv;
	/** The shell that runs a run's command, as the agent's bash runs commands. */
	shell: { shell: string; args: string[] };
	/** Who asks, and for an agent, which one, so it hears of the run's end. */
	by: RequestedBy;
	agent?: { pid: number; session?: string };
	/** Where runs keep their folders; the temporary folder's by default. */
	root?: string;
}

export interface Run {
	dir: string;
	record: RunRecord;
}

/** A place's live runs whose panes are still open, by name. */
export async function liveRuns(context: Pick<RunsContext, "panes" | "place" | "root">): Promise<Run[]> {
	const runs = liveRecords(context.place, context.root);
	const open = await Promise.all(runs.map(({ record }) => !record.pane || context.panes.isOpen(record.pane)));
	return runs.filter((_run, index) => open[index]).sort((a, b) => a.record.name.localeCompare(b.record.name));
}

/** A place's run of a run configuration, if one is live. */
export function runOf(context: Pick<RunsContext, "place" | "root">, name: string): Run | undefined {
	const dir = runDir(context.place, name, context.root);
	const record = liveRecord(dir);
	return record ? { dir, record } : undefined;
}

/**
 * Starts a run configuration, or restarts it; a start leaves one already running as it is, and says so. A run whose
 * pane is still open runs again in it; otherwise its pane opens in the runs tab.
 */
export async function startRun(
	context: RunsContext,
	configuration: RunConfiguration,
	action: "start" | "restart",
): Promise<{ run: Run; already: boolean }> {
	const root = context.root ?? runsRoot();
	const dir = runDir(context.place, configuration.name, root);
	mkdirSync(dir, { recursive: true });
	writeJson(join(placeDir(context.place, root), PLACE_FILE), context.place);
	return withLock(dir, async () => {
		const live = liveRecord(dir);
		const pane = live?.pane !== undefined && (await context.panes.isOpen(live.pane));
		if (live && pane && action === "start" && isRunning(live)) return { run: { dir, record: live }, already: true };
		writeJson(join(dir, SPEC_FILE), specOf(configuration, context.shell));
		const request = newRequest(live && pane ? "restart" : "start", context.by, context.agent);
		writeJson(join(dir, REQUEST_FILE), request);
		if (live && pane) {
			process.kill(live.wrapper, "SIGUSR1");
		} else {
			const env = { ...paneEnv(context.env), [RUN_DIR_VARIABLE]: dir };
			await context.panes.start({ name: configuration.name, cwd: configuration.cwd, env });
		}
		return { run: { dir, record: await answered(dir, request) }, already: false };
	});
}

/** Stops a run, leaving its pane to show how it ended. */
export async function stopRun(context: RunsContext, run: Run): Promise<RunRecord> {
	return withLock(run.dir, async () => {
		const live = liveRecord(run.dir);
		if (!live || !isRunning(live)) return live ?? run.record;
		const request = newRequest("stop", context.by, context.agent);
		writeJson(join(run.dir, REQUEST_FILE), request);
		process.kill(live.wrapper, "SIGUSR1");
		await answered(run.dir, request);
		return waitFor(run.dir, (record) => !isRunning(record), 15_000);
	});
}

export function isRunning(record: RunRecord): boolean {
	return record.state === "starting" || record.state === "running" || record.state === "ready";
}

function specOf(configuration: RunConfiguration, shell: RunsContext["shell"]): RunSpec {
	return {
		name: configuration.name,
		command: configuration.command,
		cwd: configuration.cwd,
		env: configuration.env,
		shell,
		...(configuration.ready ? { ready: configuration.ready } : {}),
	};
}

/** The record once the run's wrapper took a request. */
export async function answered(dir: string, request: RunRequest): Promise<RunRecord> {
	try {
		return await waitFor(dir, (record) => record.request.id === request.id, TAKE_REQUEST_MS);
	} catch {
		throw new Error(`The run's pane did not take the request in ${TAKE_REQUEST_MS / 1000} s; its folder is ${dir}`);
	}
}

/** Waits until a run's record says what is asked, or the time is up. */
export async function waitFor(
	dir: string,
	done: (record: RunRecord) => boolean,
	ms: number,
	signal?: AbortSignal,
): Promise<RunRecord> {
	const until = Date.now() + ms;
	for (;;) {
		const record = readJson<RunRecord>(join(dir, RECORD_FILE));
		if (record && done(record)) return record;
		if (Date.now() >= until || signal?.aborted) {
			throw new Error(signal?.aborted ? "Stopped waiting" : `Not done in ${Math.round(ms / 1000)} s`);
		}
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}

/** What the agent's commands' environment has that a run's pane must not: its terminal's size and the agent's marks. */
const NOT_FOR_RUNS = new Set(["COLUMNS", "LINES", "PI_CODING_AGENT", "AI_AGENT"]);

/**
 * The environment a run's pane opens with: the agent's commands', without what herdr or Casterm sets for each pane itself, such as
 * the pane's id, the terminal's size, which the run's own terminal has, and the variables that tell tools an agent runs
 * them, such as test runners that then report for an agent, since a run is yours to watch as much as the agent's.
 */
function paneEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	return Object.fromEntries(
		Object.entries(env).filter(
			(entry): entry is [string, string] =>
				entry[1] !== undefined && !/^(HERDR|CASTERM)_/.test(entry[0]) && !NOT_FOR_RUNS.has(entry[0]),
		),
	);
}

/** What a run wrote, as plain lines: all of its current log, from a byte offset, at most so many bytes. */
export function readOutput(
	record: RunRecord,
	from: number,
	maxBytes: number,
): { text: string; size: number; skipped: number } {
	let fd: number;
	try {
		fd = openSync(record.log, "r");
	} catch {
		return { text: "", size: 0, skipped: 0 };
	}
	try {
		const size = statSync(record.log).size;
		const start = Math.max(from, size - maxBytes);
		const buffer = Buffer.alloc(Math.max(0, size - start));
		readSync(fd, buffer, 0, buffer.length, start);
		return { text: plainOutput(buffer.toString("utf8")), size, skipped: start - from };
	} finally {
		closeSync(fd);
	}
}

/** How much of a run's output, from its end, a search for a line reads at most. */
const SEARCHED_BYTES = 32 * 1024 * 1024;

/**
 * Finds the first line of a run's current output that matches a pattern, as the run writes it: each look reads only the
 * whole lines written since the last, and the line being written, so a wait on a long log costs little.
 */
export function lineMatcher(pattern: RegExp): (record: RunRecord) => string | undefined {
	let file: { log: string; inode: number } | undefined;
	let offset = 0;
	return (record) => {
		let fd: number;
		try {
			fd = openSync(record.log, "r");
		} catch {
			return undefined;
		}
		try {
			const { size, ino } = fstatSync(fd);
			// A restart's log is another file, which starts over.
			if (file?.log !== record.log || file.inode !== ino || size < offset) {
				file = { log: record.log, inode: ino };
				offset = 0;
			}
			const start = Math.max(offset, size - SEARCHED_BYTES);
			const buffer = Buffer.alloc(size - start);
			readSync(fd, buffer, 0, buffer.length, start);
			const whole = buffer.lastIndexOf(10) + 1;
			const lines = plainOutput(buffer.subarray(0, whole).toString("utf8")).split("\n");
			const found = lines.find((line) => pattern.test(line));
			if (found !== undefined) return found;
			offset = start + whole;
			const writing = plainOutput(buffer.subarray(whole).toString("utf8"));
			return writing && pattern.test(writing) ? writing : undefined;
		} finally {
			closeSync(fd);
		}
	};
}

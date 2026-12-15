// Runs (CONTEXT.md): started run configurations, each in its own pane in its herdr workspace's runs tab, outliving the
// agent that started them (docs/phase-4-plan.md's step 1). Starting, restarting and stopping one writes what it asks
// into the run's folder and signals the run wrapper in its pane, or opens the pane; any agent in the herdr workspace
// sees, starts and stops the same runs, and the restart shortcut does as an agent's restart does.
import { closeSync, fstatSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { plainOutput } from "../background/describe.ts";
import type { HerdrApi, HerdrPane } from "../herdr/api.ts";
import { HERDR_PLUGIN_ID } from "../herdr/place.ts";
import { withLock } from "../tasks/lock.ts";
import type { RunConfiguration } from "./configuration.ts";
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

/** The tab a herdr workspace's runs show in. */
export const RUNS_TAB = "runs";
/** The herdr plugin's entrypoint for a run's pane. */
export const RUN_PANE_ENTRYPOINT = "run";

/** How long a run's wrapper has to take a request before the request fails. */
const TAKE_REQUEST_MS = 15_000;
const POLL_MS = 100;

export interface RunsContext {
	api: HerdrApi;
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
export async function liveRuns(context: Pick<RunsContext, "api" | "place" | "root">): Promise<Run[]> {
	const runs = liveRecords(context.place, context.root);
	const open = new Set((await context.api.panes()).map((pane) => pane.pane_id));
	return runs
		.filter(({ record }) => !record.pane || open.has(record.pane))
		.sort((a, b) => a.record.name.localeCompare(b.record.name));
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
		const pane = live?.pane ? await context.api.pane(live.pane) : undefined;
		if (live && pane && action === "start" && isRunning(live)) return { run: { dir, record: live }, already: true };
		writeJson(join(dir, SPEC_FILE), specOf(configuration, context.shell));
		const request = newRequest(live && pane ? "restart" : "start", context.by, context.agent);
		writeJson(join(dir, REQUEST_FILE), request);
		if (live && pane) {
			process.kill(live.wrapper, "SIGUSR1");
		} else {
			await openRunPane(context, dir, configuration);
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

interface HerdrTab {
	tab_id: string;
	label?: string;
}

interface LayoutPane {
	pane_id: string;
	rect?: { width: number; height: number };
	area?: { width: number; height: number };
}

/**
 * Opens a run's pane, unfocused, in its herdr workspace's runs tab, making the tab with the first run; each further
 * pane splits the largest pane there, across its longer side, so the panes make a grid.
 */
async function openRunPane(context: RunsContext, dir: string, configuration: RunConfiguration): Promise<HerdrPane> {
	const { api, place } = context;
	const env = { ...paneEnv(context.env), [RUN_DIR_VARIABLE]: dir };
	const common = {
		plugin_id: HERDR_PLUGIN_ID,
		entrypoint: RUN_PANE_ENTRYPOINT,
		cwd: configuration.cwd,
		env,
		focus: false,
	};
	const tabs = (await api.request<{ tabs: HerdrTab[] }>("tab.list", { workspace_id: place.workspace })).tabs;
	const tab = tabs.find((each) => each.label === RUNS_TAB);
	const panes = tab ? (await api.panes(place.workspace)).filter((pane) => pane.tab_id === tab.tab_id) : [];
	let opened: HerdrPane;
	if (!tab || panes.length === 0) {
		opened = (
			await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", { ...common, placement: "tab" })
		).plugin_pane.pane;
		await api.request("tab.rename", { tab_id: opened.tab_id, label: RUNS_TAB });
	} else {
		const { target, direction } = await splitTarget(api, panes);
		// herdr refuses a split that names a workspace as well as the pane it splits.
		opened = (
			await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", {
				...common,
				placement: "split",
				target_pane_id: target,
				direction,
			})
		).plugin_pane.pane;
	}
	await api.request("pane.rename", { pane_id: opened.pane_id, label: configuration.name }).catch(() => undefined);
	return opened;
}

/** The pane a new run's pane splits, the largest in the runs tab, and across which side, its longer one on screen. */
async function splitTarget(
	api: HerdrApi,
	panes: readonly HerdrPane[],
): Promise<{ target: string; direction: "right" | "down" }> {
	const first = panes[0] as HerdrPane;
	try {
		const layout = (await api.request<{ layout: { panes: LayoutPane[] } }>("pane.layout", { pane_id: first.pane_id }))
			.layout;
		const sized = layout.panes
			.map((pane) => ({ id: pane.pane_id, size: pane.rect ?? pane.area }))
			.filter((pane): pane is { id: string; size: { width: number; height: number } } => !!pane.size)
			.sort((a, b) => b.size.width * b.size.height - a.size.width * a.size.height);
		const largest = sized[0];
		if (largest && largest.size.width > 0 && largest.size.height > 0) {
			// A terminal's cells are about twice as tall as they are wide.
			return { target: largest.id, direction: largest.size.width >= 2 * largest.size.height ? "right" : "down" };
		}
	} catch {}
	const last = panes[panes.length - 1] as HerdrPane;
	return { target: last.pane_id, direction: panes.length % 2 === 1 ? "right" : "down" };
}

/** What the agent's commands' environment has that a run's pane must not: its terminal's size and the agent's marks. */
const NOT_FOR_RUNS = new Set(["COLUMNS", "LINES", "PI_CODING_AGENT", "AI_AGENT"]);

/**
 * The environment a run's pane opens with: the agent's commands', without what herdr sets for each pane itself, such as
 * the pane's id, the terminal's size, which the run's own terminal has, and the variables that tell tools an agent runs
 * them, such as test runners that then report for an agent, since a run is yours to watch as much as the agent's.
 */
function paneEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	return Object.fromEntries(
		Object.entries(env).filter(
			(entry): entry is [string, string] =>
				entry[1] !== undefined && !entry[0].startsWith("HERDR_") && !NOT_FOR_RUNS.has(entry[0]),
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

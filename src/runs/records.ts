// Where a run keeps what it is: a folder of its own under ~/.castro/runs, for its herdr workspace and checkout, holding
// what to run, the last request made of it, its record, and its output's logs, the current run's and the one before.
// It is under the home folder rather than the temporary one, since the herdr plugin's actions and the agents in herdr's
// panes may be given different temporary folders. A folder whose wrapper is gone is removed as runs are listed. The
// run wrapper in its pane writes the record; whoever starts, restarts or stops the run writes what to run and the
// request, and signals it.
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { processExists } from "../processes.ts";
import type { Readiness } from "./configuration.ts";

/** Who asked for what was last done to a run: the agent (any agent's tool) or you (the restart shortcut or a key). */
export type RequestedBy = "agent" | "you";

/** What to run, as the run wrapper reads it each time it starts the run. */
export interface RunSpec {
	name: string;
	command: string;
	cwd: string;
	/** What it adds to the environment the pane was opened with. */
	env: Record<string, string>;
	shell: { shell: string; args: string[] };
	ready?: Readiness;
}

/** The last thing asked of a run. */
export interface RunRequest {
	id: string;
	action: "start" | "restart" | "stop";
	by: RequestedBy;
	/** The agent that asked, by its process id, which hears of the run's end. */
	agent?: number;
	/** That agent's session. */
	session?: string;
}

export type RunState = "starting" | "running" | "ready" | "exited" | "stopped";

/** What a run is, as its wrapper records it. */
export interface RunRecord {
	name: string;
	command: string;
	cwd: string;
	/** The herdr pane it shows in. */
	pane?: string;
	/** The run wrapper's process id. */
	wrapper: number;
	/** The command's process id, the leader of its process group, while it runs. */
	pid?: number;
	/** How often it started, counting its restarts. */
	generation: number;
	state: RunState;
	started: number;
	readyAt?: number;
	ended?: number;
	/** How it exited, when it did; a signal counts as 128 and the signal's number, as shells count it. */
	exitCode?: number;
	stoppedBy?: RequestedBy;
	/** Its readiness signal; without one, what Castro knows of common servers applies. */
	ready?: Readiness;
	/** The request this generation answers, so whoever made it knows it took effect. */
	request: RunRequest;
	log: string;
	previousLog?: string;
}

/** What identifies a herdr workspace's runs of one checkout. */
export interface RunsPlace {
	/** The herdr server's socket, which names its session. */
	session: string;
	/** The herdr workspace the runs start in. */
	workspace: string;
	/** The checkout. */
	root: string;
}

export function runsRoot(home = homedir()): string {
	return join(home, ".castro", "runs");
}

/** The folder of a herdr workspace's runs of one checkout. */
export function placeDir(place: RunsPlace, root = runsRoot()): string {
	const key = createHash("sha256").update(`${place.session}\n${place.workspace}\n${place.root}`).digest("hex");
	return join(root, key.slice(0, 16));
}

/** A run's own folder, named after its run configuration in a form any file system takes. */
export function runDir(place: RunsPlace, name: string, root = runsRoot()): string {
	const safe = name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 60);
	const hash = createHash("sha256").update(name).digest("hex").slice(0, 8);
	return join(placeDir(place, root), `${safe}-${hash}`);
}

export const SPEC_FILE = "spec.json";
export const REQUEST_FILE = "request.json";
export const RECORD_FILE = "run.json";
export const PLACE_FILE = "place.json";

export function writeJson(file: string, value: unknown): void {
	writeFileAtomically(file, `${JSON.stringify(value, null, "\t")}\n`);
}

export function readJson<T>(file: string): T | undefined {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch {
		return undefined;
	}
}

export function newRequest(action: RunRequest["action"], by: RequestedBy, agent?: { pid: number; session?: string }) {
	const request: RunRequest = { id: randomUUID(), action, by };
	if (agent) {
		request.agent = agent.pid;
		if (agent.session) request.session = agent.session;
	}
	return request;
}

/** A run's record, if its wrapper still runs; a record whose wrapper is gone tells of no run. */
export function liveRecord(dir: string): RunRecord | undefined {
	const record = readJson<RunRecord>(join(dir, RECORD_FILE));
	return record && processExists(record.wrapper) ? record : undefined;
}

/** Removes a run's folder whose wrapper is gone, as after its pane closed or herdr stopped. */
function forgetIfGone(dir: string): void {
	const record = readJson<RunRecord>(join(dir, RECORD_FILE));
	if (record && !processExists(record.wrapper)) rmSync(dir, { recursive: true, force: true });
}

/** The records of a place's runs whose wrappers still run, by their folders. */
export function liveRecords(place: RunsPlace, root = runsRoot()): { dir: string; record: RunRecord }[] {
	const dir = placeDir(place, root);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names.flatMap((name) => {
		const runFolder = join(dir, name);
		const record = liveRecord(runFolder);
		if (!record) forgetIfGone(runFolder);
		return record ? [{ dir: runFolder, record }] : [];
	});
}

/** Every live run's folder and record, in every place, as the restart shortcut finds the run of a pane. */
export function allLiveRecords(root = runsRoot()): { dir: string; record: RunRecord; place?: RunsPlace }[] {
	let places: string[];
	try {
		places = readdirSync(root);
	} catch {
		return [];
	}
	return places.flatMap((placeName) => {
		const place = readJson<RunsPlace>(join(root, placeName, PLACE_FILE));
		let runs: string[];
		try {
			runs = readdirSync(join(root, placeName));
		} catch {
			return [];
		}
		return runs.flatMap((runName) => {
			const dir = join(root, placeName, runName);
			const record = liveRecord(dir);
			return record ? [{ dir, record, ...(place ? { place } : {}) }] : [];
		});
	});
}

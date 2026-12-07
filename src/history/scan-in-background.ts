// Runs the scan of pi's session files on a worker thread, from the entry the build emits beside pi's bundle, so the
// agent's terminal never stalls on the first scan, which reads every file. Code run from Castro's source, as unit
// tests are, has no such entry, and scans on its own thread, giving the event loop a turn every few megabytes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { log } from "../log.ts";
import { readSettings } from "../settings.ts";
import { thisPackageDir } from "../setup/castro-package.ts";
import { type ScanResult, scanSessions } from "./scan.ts";

/** The scan's entry in the built package, as build/castro-build-hooks.ts names it. */
export const SCAN_WORKER_ENTRY = "castro-session-scan";
/** At most how much memory the scan's worker may take, which no session file comes near. */
const WORKER_HEAP_MB = 256;

function workerFile(): string | undefined {
	try {
		const file = join(thisPackageDir(), "pi", "dist", "bundle", `${SCAN_WORKER_ENTRY}.js`);
		return existsSync(file) ? file : undefined;
	} catch {
		return undefined;
	}
}

/** One scan at a time in a process; another asked for meanwhile shares it. */
let running: Promise<ScanResult | undefined> | undefined;

/** Brings the session index up to date; resolves with what the scan did, or undefined if it failed, which it logs. */
export function scanInBackground(home: string, sessionsDir: string): Promise<ScanResult | undefined> {
	running ??= scan(home, sessionsDir).finally(() => {
		running = undefined;
	});
	return running;
}

function scan(home: string, sessionsDir: string): Promise<ScanResult | undefined> {
	const file = workerFile();
	// Read as each scan starts, so a change to how long sessions are kept holds from the next search on.
	const { history } = readSettings(home).settings;
	if (!file) {
		return scanSessions({ home, sessionsDir, history }).catch((error: Error) => {
			log("history", `the scan of the session files failed: ${error.message}`, home);
			return undefined;
		});
	}
	return new Promise((resolve) => {
		let result: ScanResult | undefined;
		const worker = new Worker(file, {
			workerData: { home, sessionsDir, history },
			stdout: true,
			stderr: true,
			resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
		});
		// It keeps a script's castro -p running until it ends, as the run waits on its briefing; an agent that quits
		// meanwhile exits, and the next scan goes on from where this one stopped.
		worker.stdout.resume();
		worker.stderr
			.setEncoding("utf8")
			.on("data", (data: string) => log("history", `the scan wrote: ${data.trim()}`, home));
		worker.on("message", (message: ScanResult) => {
			result = message;
		});
		worker.on("error", (error: Error) =>
			log("history", `the scan of the session files failed: ${error.message}`, home),
		);
		worker.on("exit", () => resolve(result));
	});
}

import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type AgentState = "idle" | "working" | "blocked";

interface HerdrPane {
	bin: string;
	paneId: string;
}

interface SessionRef {
	id: string;
	path: string | undefined;
	resumeArgv: string[];
}

type Report =
	| { kind: "state"; state: AgentState; message: string | undefined; session: SessionRef | undefined }
	| { kind: "release" };

const SOURCE = "castro";
const AGENT = "castro";
const REPORT_TIMEOUT_MS = 2_000;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8 * 1024;

/**
 * Sends reports to herdr one at a time.
 * While one is in flight only the newest waiting report is kept, so a slow herdr never delays the agent
 * and never receives stale state.
 */
class HerdrChannel {
	readonly #pane: HerdrPane;
	#lastSeq = 0;
	#inFlight: Promise<void> | undefined;
	#waiting: Report | undefined;

	constructor(pane: HerdrPane) {
		this.#pane = pane;
	}

	send(report: Report): void {
		this.#waiting = report;
		if (!this.#inFlight) this.#sendWaiting();
	}

	/** Drops any waiting report, lets the one in flight finish, then sends this one and waits for it. */
	async sendLast(report: Report): Promise<void> {
		this.#waiting = undefined;
		await this.#inFlight;
		await this.#run(report);
	}

	#sendWaiting(): void {
		const report = this.#waiting;
		if (!report) return;
		this.#waiting = undefined;
		this.#inFlight = this.#run(report).finally(() => {
			this.#inFlight = undefined;
			this.#sendWaiting();
		});
	}

	#run(report: Report): Promise<void> {
		// herdr ignores a report whose number is not higher than the last one it accepted from this source,
		// including reports from an earlier castro process, so the number follows the clock.
		this.#lastSeq = Math.max(Date.now(), this.#lastSeq + 1);
		const args = this.#args(report, this.#lastSeq);
		return new Promise((resolve) => {
			execFile(this.#pane.bin, args, { timeout: REPORT_TIMEOUT_MS }, (error, stdout, stderr) => {
				log(`${args.join(" ")}\n  -> ${error ? `error: ${stderr.trim() || error.message}` : stdout.trim()}`);
				resolve();
			});
		});
	}

	#args(report: Report, seq: number): string[] {
		const common = ["--source", SOURCE, "--agent", AGENT, "--seq", String(seq)];
		if (report.kind === "release") return ["pane", "release-agent", this.#pane.paneId, ...common];

		const args = ["pane", "report-agent", this.#pane.paneId, ...common, "--state", report.state];
		if (report.message) args.push("--message", report.message);
		if (report.session) {
			args.push("--agent-session-id", report.session.id);
			if (report.session.path) args.push("--agent-session-path", report.session.path);
			args.push("--", ...report.session.resumeArgv);
		}
		return args;
	}
}

function findHerdrPane(): HerdrPane | undefined {
	const { HERDR_ENV, HERDR_BIN_PATH, HERDR_PANE_ID } = process.env;
	if (HERDR_ENV !== "1" || !HERDR_BIN_PATH || !HERDR_PANE_ID) return undefined;
	return { bin: HERDR_BIN_PATH, paneId: HERDR_PANE_ID };
}

/** Synchronous, so lines written during shutdown are not lost to process.exit(). */
function log(line: string): void {
	const path = process.env.CASTRO_HERDR_LOG;
	if (!path) return;
	try {
		appendFileSync(path, `${new Date().toISOString()} ${line}\n`);
	} catch {}
}

let stoppedBySignal = false;
let watchingSignals = false;

/**
 * pi ends the session with reason "quit" both when you quit and when it gets SIGHUP or SIGTERM,
 * which is what a herdr server restart sends. Only the first may release the pane:
 * releasing on a restart would make herdr forget the resume command.
 * Only called once pi's interactive mode has installed its own handlers, which exit the process;
 * a listener alone would stop Node from exiting on these signals.
 */
function watchStopSignals(): void {
	if (watchingSignals) return;
	watchingSignals = true;
	for (const signal of ["SIGHUP", "SIGTERM"] as const) {
		process.on(signal, () => {
			stoppedBySignal = true;
		});
	}
}

/** herdr only accepts resume commands that a shell-free restore can run safely. */
function isAcceptedResumeArgv(argv: string[]): boolean {
	if (argv.length === 0 || argv.length > MAX_RESUME_ARGS) return false;
	if (Buffer.byteLength(argv.join(" ")) > MAX_RESUME_BYTES) return false;
	return argv.every((arg) => !/['\p{Cc}]/u.test(arg));
}

function resumableSession(ctx: ExtensionContext): SessionRef | undefined {
	const id = ctx.sessionManager.getSessionId();
	const path = ctx.sessionManager.getSessionFile();
	if (!path) return undefined; // an in-memory session (--no-session) cannot be resumed
	// By path, because pi writes the session file only after the first message: opening a missing path
	// starts the session there, while an unknown id is an error. A path also opens a session from another
	// directory without pi's fork prompt. The id covers paths that herdr would reject.
	const resumeArgv = [["castro", "--session", path], ["castro", "--session", id]].find(isAcceptedResumeArgv);
	return resumeArgv && { id, path, resumeArgv };
}

// Module level, so it survives pi re-running extension factories when it replaces the session.
const pane = findHerdrPane();
const channel = pane && new HerdrChannel(pane);

export function herdrReporter(pi: ExtensionAPI): void {
	if (!channel) return;

	let active = false;
	let session: SessionRef | undefined;
	const report = (state: AgentState, message?: string) => {
		if (active) channel.send({ kind: "state", state, message, session });
	};

	pi.on("session_start", (event, ctx) => {
		active = ctx.mode === "tui";
		if (active) watchStopSignals();
		session = resumableSession(ctx);
		log(`session_start reason=${event.reason} id=${session?.id ?? "-"}`);
		report(ctx.isIdle() ? "idle" : "working");
	});
	pi.on("agent_start", () => report("working"));
	pi.on("agent_settled", () => report("idle"));
	pi.on("ui_prompt_start", (event) => report("blocked", event.title));
	pi.on("ui_prompt_end", (_event, ctx) => report(ctx.isIdle() ? "idle" : "working"));
	pi.on("session_shutdown", async (event) => {
		// Replacing the session keeps the pane; the next session_start reports the new session.
		if (!active || event.reason !== "quit") return;
		// pi prepends its signal handler, which may reach this point before the listener above has run.
		await nextMacrotask();
		log(`session_shutdown reason=quit stoppedBySignal=${stoppedBySignal}`);
		if (stoppedBySignal) return;
		await channel.sendLast({ kind: "release" });
	});
}

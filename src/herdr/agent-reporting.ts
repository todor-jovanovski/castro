// Castro reports its own state and resume command to herdr, rather than relying on herdr recognising pi (ADR-0004).
// How, and why, is in the spec's findings for experiment 4.
import { execFile } from "node:child_process";
import type { EventEmitter } from "node:events";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isOwnOverlay, promptQuestion } from "../agent/own-overlays.ts";
import { castermPlace } from "../casterm/api.ts";
import { CastermChannel } from "../casterm/reporting.ts";
import { log } from "../log.ts";

export type AgentState = "idle" | "working" | "blocked";

export interface HerdrPane {
	bin: string;
	paneId: string;
}

export interface SessionRef {
	id: string;
	path: string;
	resumeArgv: string[];
}

export type Report =
	| { kind: "state"; state: AgentState; message: string | undefined; session: SessionRef | undefined }
	/** What herdr shows for the pane, display only: the session's title, or none. */
	| { kind: "title"; title: string | undefined }
	| { kind: "release" };

/** Where the agent's pane hears of its state: herdr, or Casterm. */
export interface PaneChannel {
	send(report: Report): void;
	/** Sends a report after those before it, and waits for it. */
	sendLast(report: Report): Promise<void>;
	/** Called with the environment's error when a report fails. */
	onError: ((message: string) => void) | undefined;
}

/** Runs one herdr command; resolves with its error message if it failed, never rejects. */
export type HerdrRunner = (bin: string, args: string[]) => Promise<string | undefined>;

const SOURCE = "castro";
/** The agent Castro reports itself as, which herdr lists for its panes. */
export const CASTRO_AGENT = "castro";
const REPORT_TIMEOUT_MS = 2_000;
// What herdr accepts as a resume command, which it runs without a shell.
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8 * 1024;

/** The herdr pane this process runs in, if it runs in one. */
export function findHerdrPane(env: NodeJS.ProcessEnv = process.env): HerdrPane | undefined {
	const { HERDR_ENV, HERDR_BIN_PATH, HERDR_PANE_ID } = env;
	if (HERDR_ENV !== "1" || !HERDR_BIN_PATH || !HERDR_PANE_ID) return undefined;
	return { bin: HERDR_BIN_PATH, paneId: HERDR_PANE_ID };
}

const runHerdr: HerdrRunner = (bin, args) =>
	new Promise((resolve) => {
		execFile(bin, args, { timeout: REPORT_TIMEOUT_MS }, (error, _stdout, stderr) => {
			resolve(error ? stderr.trim() || error.message : undefined);
		});
	});

/**
 * Sends reports to herdr one at a time, in the order they came. While one is in flight only the newest waiting report
 * of each kind is kept, so a slow herdr never delays the agent and never receives stale state, and the session's title
 * follows the state that makes the pane castro's.
 */
export class HerdrChannel implements PaneChannel {
	readonly #pane: HerdrPane;
	readonly #run: HerdrRunner;
	readonly #now: () => number;
	#lastSeq = 0;
	#inFlight: Promise<void> | undefined;
	readonly #waiting = new Map<Report["kind"], Report>();
	/** Called with herdr's error when a report fails. */
	onError: ((message: string) => void) | undefined;

	constructor(pane: HerdrPane, run: HerdrRunner = runHerdr, now: () => number = Date.now) {
		this.#pane = pane;
		this.#run = run;
		this.#now = now;
	}

	send(report: Report): void {
		this.#waiting.set(report.kind, report);
		if (!this.#inFlight) this.#sendWaiting();
	}

	/** Drops any waiting report, lets the one in flight finish, then sends this one and waits for it. */
	async sendLast(report: Report): Promise<void> {
		this.#waiting.clear();
		await this.#inFlight;
		await this.#deliver(report);
	}

	#sendWaiting(): void {
		const [next] = this.#waiting;
		if (!next) return;
		const [kind, report] = next;
		this.#waiting.delete(kind);
		this.#inFlight = this.#deliver(report).finally(() => {
			this.#inFlight = undefined;
			this.#sendWaiting();
		});
	}

	async #deliver(report: Report): Promise<void> {
		// herdr ignores a report whose number is not higher than the last one it accepted from this source, including
		// reports from an earlier castro in the same pane, so the number follows the clock.
		this.#lastSeq = Math.max(this.#now(), this.#lastSeq + 1);
		const error = await this.#run(this.#pane.bin, herdrArgs(this.#pane.paneId, report, this.#lastSeq));
		const what =
			report.kind === "release"
				? "released the pane"
				: report.kind === "title"
					? "reported the session's title"
					: `reported ${report.state}`;
		log("herdr", `${what} in ${this.#pane.paneId}${error ? ` but herdr refused: ${error}` : ""}`);
		if (error) this.onError?.(error);
	}
}

export function herdrArgs(paneId: string, report: Report, seq: number): string[] {
	const common = ["--source", SOURCE, "--agent", CASTRO_AGENT, "--seq", String(seq)];
	if (report.kind === "release") return ["pane", "release-agent", paneId, ...common];
	if (report.kind === "title") {
		const title = report.title ? ["--title", report.title] : ["--clear-title"];
		return ["pane", "report-metadata", paneId, ...common, ...title];
	}

	const args = ["pane", "report-agent", paneId, ...common, "--state", report.state];
	if (report.message) args.push("--message", report.message);
	if (report.session) {
		args.push("--agent-session-id", report.session.id, "--agent-session-path", report.session.path);
		args.push("--", ...report.session.resumeArgv);
	}
	return args;
}

/** herdr only accepts resume commands that a restore without a shell can run safely. */
export function isAcceptedResumeArgv(argv: string[]): boolean {
	if (argv.length === 0 || argv.length > MAX_RESUME_ARGS) return false;
	if (Buffer.byteLength(argv.join(" ")) > MAX_RESUME_BYTES) return false;
	return argv.every((arg) => !/['\p{Cc}]/u.test(arg));
}

/**
 * How to resume the session: by path, because pi writes the session file only after the first message, and opening a
 * missing path starts the session there while an unknown id is an error. A path also opens a session from another
 * folder without pi's fork prompt. The id covers paths that herdr would refuse.
 */
export function resumableSession(id: string, path: string | undefined): SessionRef | undefined {
	if (!path) return undefined; // a session kept only in memory (--no-session) cannot be resumed
	const resumeArgv = [
		["castro", "--session", path],
		["castro", "--session", id],
	].find(isAcceptedResumeArgv);
	return resumeArgv && { id, path, resumeArgv };
}

let stoppedBySignal = false;
let terminalLost = false;
let watchingSignals = false;
let restarting = false;

/** The errors of a standard stream whose terminal went away, as pi's interactive mode counts them. */
const DEAD_TERMINAL_ERRORS = new Set(["EIO", "EPIPE", "ENOTCONN", "ENOTTY"]);

/**
 * Keeps the pane's agent and resume command as the agent quits to start again in the same process, which reports its
 * session anew, so herdr never sees the pane without its agent.
 */
export function keepPaneForRestart(): void {
	restarting = true;
}

/**
 * Whether the agent quits for good: not to start again in its place, and not stopped by a signal or the loss of its
 * terminal, as herdr's restart stops it before it resumes the session. Asked as the session shuts down, after a
 * macrotask, since pi's own handlers may get there before the listeners that tell.
 */
export function quitsForGood(): boolean {
	return !stoppedBySignal && !terminalLost && !restarting;
}

/**
 * Calls back when a standard stream fails as one does whose terminal went away, which pi's interactive mode quits on.
 * It only listens: an error that is no terminal's going away is thrown on, as Node would, when no other listener takes
 * it.
 */
export function onTerminalLost(streams: readonly EventEmitter[], lost: () => void): void {
	for (const stream of streams) {
		stream.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code && DEAD_TERMINAL_ERRORS.has(error.code)) lost();
			else if (stream.listenerCount("error") === 1) throw error;
		});
	}
}

/**
 * pi ends the session with reason "quit" when you quit, when it gets SIGHUP or SIGTERM, and when its terminal goes
 * away: a herdr server restart closes the pane's terminal and signals the agent, and on a busy Mac the terminal's loss
 * can reach pi first. Only your quitting may release the pane: releasing on a restart would make herdr forget the
 * resume command. Called only once pi's interactive mode has installed its own handlers, which exit the process; a
 * listener alone would keep Node from exiting on these signals.
 */
function watchStopSignals(): void {
	if (watchingSignals) return;
	watchingSignals = true;
	for (const signal of ["SIGHUP", "SIGTERM"] as const) {
		process.on(signal, () => {
			stoppedBySignal = true;
		});
	}
	onTerminalLost([process.stdin, process.stdout, process.stderr], () => {
		terminalLost = true;
	});
}

// At module level, so it outlives the extension runtime that pi rebuilds when it replaces the session.
const pane = findHerdrPane();
const casterm = castermPlace();
const paneChannel: PaneChannel | undefined = pane ? new HerdrChannel(pane) : casterm && new CastermChannel(casterm);

/** Has the environment show a session's title for the agent's pane, when the agent runs in one. */
export function reportTitle(title: string | undefined, channel: PaneChannel | undefined = paneChannel): void {
	channel?.send({ kind: "title", title });
}

/** Reports the agent's state and resume command while it runs in pi's interactive mode in a herdr or Casterm pane. */
export function paneReporting(pi: ExtensionAPI, channel: PaneChannel | undefined = paneChannel): void {
	if (!channel) return;

	let active = false;
	let session: SessionRef | undefined;
	let warned = false;
	/** The question open now, if any, which keeps the pane blocked while a run under it starts or ends. */
	let question: { title?: string } | undefined;
	const report = (state: AgentState, message?: string) => {
		if (!active) return;
		if (question) channel.send({ kind: "state", state: "blocked", message: question.title, session });
		else channel.send({ kind: "state", state, message, session });
	};
	const reportCurrent = (ctx: ExtensionContext) => report(ctx.isIdle() ? "idle" : "working");

	pi.on("session_start", (_event, ctx) => {
		// Only the interactive mode is an agent in a pane; print, JSON and RPC runs are commands.
		active = ctx.mode === "tui";
		if (!active) return;
		watchStopSignals();
		channel.onError = (message) => {
			if (warned) return;
			warned = true;
			ctx.ui.notify(`Castro's state does not reach ${pane ? "herdr" : "Casterm"}: ${message}`, "warning");
		};
		session = resumableSession(ctx.sessionManager.getSessionId(), ctx.sessionManager.getSessionFile());
		question = undefined;
		reportCurrent(ctx);
	});
	pi.on("agent_start", () => report("working"));
	pi.on("agent_settled", () => report("idle"));
	pi.on("ui_prompt_start", (event) => {
		if (isOwnOverlay(event.kind)) return;
		question = { title: promptQuestion(event.kind, event.title) };
		report("blocked");
	});
	pi.on("ui_prompt_end", (event, ctx) => {
		if (isOwnOverlay(event.kind)) return;
		question = undefined;
		reportCurrent(ctx);
	});
	pi.on("session_shutdown", async (event) => {
		// Replacing the session keeps the pane; the next session_start reports the new session.
		if (!active || event.reason !== "quit") return;
		// pi prepends its signal handler, which may reach this point before the listener above has run.
		await nextMacrotask();
		if (stoppedBySignal || terminalLost) {
			const why = stoppedBySignal ? "stopped by a signal" : "its terminal went away";
			log("herdr", `${why}, as when herdr restarts, so the pane keeps its resume command`);
			return;
		}
		if (restarting) {
			log("herdr", "restarting, so the pane keeps its agent and resume command");
			return;
		}
		await channel.sendLast({ kind: "release" });
	});
}

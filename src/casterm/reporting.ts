// The agent's state in Casterm's sidebar and tabs, what it asks, and the command that resumes its session after a
// restart. Casterm reads other agents' state off their screens; Castro's own word is exact and says what it asks.
import type { EventEmitter } from "node:events";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isOwnOverlay, promptQuestion } from "../agent/own-overlays.ts";
import { log } from "../log.ts";
import { CastermApi, type CastermPlace, castermPlace } from "./api.ts";

export type AgentState = "idle" | "working" | "blocked";

export interface ReportedState {
	state: AgentState;
	/** What the agent asks, if anything. */
	message?: string;
	/** The command that resumes its session. */
	resume?: string[];
}

export class CastermChannel {
	readonly #api: CastermApi;
	readonly #pane: number;
	/** The session's title, which stands for what the agent does while it asks nothing. */
	#title: string | undefined;
	#last: ReportedState | undefined;
	/** Reports go one after the other, so an older state never lands on a newer one. */
	#sent: Promise<void> = Promise.resolve();
	/** Called with Casterm's error when a report fails. */
	onError: ((message: string) => void) | undefined;

	constructor(place: CastermPlace) {
		this.#api = new CastermApi(place.socket);
		this.#pane = place.pane;
	}

	setTitle(title: string | undefined): void {
		this.#title = title;
		if (this.#last) this.setState(this.#last);
	}

	setState(state: ReportedState): void {
		this.#last = state;
		void this.#report({ ...state, message: state.message ?? this.#title });
	}

	/** Gives up the session's resume command, after the reports before it. */
	release(): Promise<void> {
		this.#last = undefined;
		return this.#report({ state: "idle" });
	}

	#report(state: ReportedState): Promise<void> {
		this.#sent = this.#sent
			.then(() => this.#api.request<void>("report", { pane: this.#pane, name: "castro", ...state }))
			.catch((error: Error) => {
				log("casterm", error.message);
				this.onError?.(error.message);
			});
		return this.#sent;
	}
}

/**
 * How to resume a session: by path, because pi writes the session file only after the first message, and opening a
 * missing path starts the session there while an unknown id is an error. A path also opens a session from another
 * folder without pi's fork prompt. One kept only in memory (--no-session) cannot be resumed.
 */
export function resumeCommand(path: string | undefined): string[] | undefined {
	return path ? ["castro", "--session", path] : undefined;
}

let stoppedBySignal = false;
let terminalLost = false;
let restarting = false;
let watchingSignals = false;

/** The errors of a standard stream whose terminal went away, as pi's interactive mode counts them. */
const DEAD_TERMINAL_ERRORS = new Set(["EIO", "EPIPE", "ENOTCONN", "ENOTTY"]);

/** Keeps the pane's resume command as the agent quits to start again in the same process, which reports anew. */
export function keepPaneForRestart(): void {
	restarting = true;
}

/**
 * Whether the agent quits for good: not to start again in its place, and not stopped by a signal or the loss of its
 * terminal, as Casterm's end stops it before Casterm resumes the session. Asked as the session shuts down, and answered
 * after a macrotask, since pi's own handlers may get there before the listeners that tell.
 */
export async function quitsForGood(): Promise<boolean> {
	await nextMacrotask();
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
 * away, which on a busy Mac can reach pi before the signal. Only your quitting may give up the resume command. Called
 * only once pi's interactive mode has installed its own handlers, which exit the process; a listener alone would keep
 * Node from exiting on these signals.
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
const place = castermPlace();
const channel = place && new CastermChannel(place);

/** Has Casterm show a session's title for the agent's pane, when the agent runs in one. */
export function reportTitle(title: string | undefined): void {
	channel?.setTitle(title);
}

/** Reports the agent's state and resume command while it runs in pi's interactive mode in a pane of Casterm's. */
export function reportToCasterm(pi: ExtensionAPI): void {
	if (!channel) return;

	let active = false;
	let resume: string[] | undefined;
	let warned = false;
	/** The question open now, if any, which keeps the pane blocked while a run under it starts or ends. */
	let question: { title?: string } | undefined;
	const report = (state: AgentState) => {
		if (!active) return;
		channel.setState(question ? { state: "blocked", message: question.title, resume } : { state, resume });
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
			ctx.ui.notify(`Castro's state does not reach Casterm: ${message}`, "warning");
		};
		resume = resumeCommand(ctx.sessionManager.getSessionFile());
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
		if (await quitsForGood()) await channel.release();
	});
}

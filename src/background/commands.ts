// Background commands (CONTEXT.md): commands an agent runs on while its session goes on, started in the background by
// the agent or moved there by you while they ran in the foreground. Each is a shell in a process group of its own, a
// child of the agent, so it never outlives it (ADR-0011), with all its output in a log file the agent can read and the
// end of it kept in memory for the screens that show it.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { processFolder } from "../processes.ts";

export type CommandState = "running" | "exited" | "stopped" | "failed";

export type StoppedBy = "you" | "agent" | "timeout" | "quit";

export interface BackgroundCommand {
	/** Its id in this agent, as bg1. */
	id: string;
	command: string;
	cwd: string;
	started: number;
	ended?: number;
	state: CommandState;
	/** How it exited, when it did; a signal counts as 128 and the signal's number, as shells count it. */
	exitCode?: number;
	/** Who or what stopped it, when it was stopped: you, the agent, its timeout, or the agent quitting. */
	stoppedBy?: StoppedBy;
	/** Why it failed to start, when it did. */
	error?: string;
	/** The file holding all of its output. */
	log: string;
	/** How many bytes of output it wrote. */
	size: number;
	/** Whether it started in the foreground, and you moved it here. */
	moved: boolean;
	/** The session that started it. */
	session?: string;
	/** Its shell's process, the leader of its process group, once it started. */
	pid?: number;
}

/** How a command is run: pi's shell for the agent's commands, in the environment it gives them. */
export interface CommandSpec {
	/** The command as the agent wrote it, which the screens show. */
	command: string;
	/** What the shell runs, when it differs, as with the shell command prefix of pi's settings. */
	run?: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	shell: { shell: string; args: string[] };
	session?: string;
}

export interface ForegroundOptions {
	onData: (data: Buffer) => void;
	signal?: AbortSignal;
	/** pi's bash tool's timeout, in seconds. */
	timeout?: number;
}

/** A command that runs in the foreground, as the agent's bash tool waits on it, until you move it to the background. */
export interface ForegroundRun {
	/** Resolves as pi's shell execution does: with the exit code, or throwing "aborted" or "timeout:<seconds>". */
	done: Promise<{ exitCode: number | null }>;
	/** Resolves with the command as a background one once you moved it there; never resolves otherwise. */
	moved: Promise<BackgroundCommand>;
	/** Its shell's process, once it started. */
	pid?: number;
}

/** How much of each command's output the screens and messages keep in memory. */
const TAIL_CHARS = 64 * 1024;
/** How long output may still arrive after the shell exited, from a process it left behind. */
const EXIT_STDIO_GRACE_MS = 100;
/** How long a stopped command has to end on its own before it is killed. */
const STOP_GRACE_MS = 3000;
/** How often output tells the screens to draw again, at most. */
const OUTPUT_CHANGE_MS = 100;
/** How many ended commands the agent keeps, with their output, before it forgets the oldest. */
const KEPT_ENDED = 50;

interface Entry {
	info: BackgroundCommand;
	child?: ChildProcess;
	fd?: number;
	decoder: StringDecoder;
	tail: string;
	/** Up to where the agent read its output, in bytes. */
	read: number;
	foreground?: { onData?: (data: Buffer) => void; detach: () => void; moved: (command: BackgroundCommand) => void };
	/** Whether it is still being started, when a failure is the starter's to tell. */
	starting: boolean;
	ended: Promise<void>;
	end: () => void;
}

/** Signals a process group, which ignores one that is gone. */
function signalGroup(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(-pid, signal);
	} catch {}
}

/**
 * Sends a process group a signal that reaches all of it before any of it goes on: macOS signals a group's processes
 * one by one, so a shell running `a; b` could start b while a dies, as pi's own stop guards against.
 */
function signalWhole(pid: number, signal: NodeJS.Signals): void {
	signalGroup(pid, "SIGSTOP");
	signalGroup(pid, signal);
	signalGroup(pid, "SIGCONT");
}

export class BackgroundCommands {
	readonly #dir: string;
	readonly #now: () => number;
	readonly #entries = new Map<string, Entry>();
	readonly #listeners = new Set<() => void>();
	readonly #endListeners = new Set<(command: BackgroundCommand) => void>();
	#next = 1;
	#foregroundNext = 1;
	#outputTimer: NodeJS.Timeout | undefined;

	/** Keeps logs in a folder of the agent's own, removing those of agents that are gone. */
	constructor(root: string, options: { pid?: number; now?: () => number } = {}) {
		this.#now = options.now ?? Date.now;
		this.#dir = processFolder(root, options.pid);
	}

	/** Every command in the background, the latest first. */
	list(): BackgroundCommand[] {
		return [...this.#entries.values()]
			.filter((entry) => !entry.foreground)
			.map((entry) => ({ ...entry.info }))
			.reverse();
	}

	get(id: string): BackgroundCommand | undefined {
		const entry = this.#entries.get(id);
		return entry && !entry.foreground ? { ...entry.info } : undefined;
	}

	running(): number {
		return this.list().filter((command) => command.state === "running").length;
	}

	/** Gives a session's commands, the foreground's too, to the session that carries on from it, whose end they reach. */
	handOver(from: string, to: string): void {
		for (const entry of this.#entries.values()) if (entry.info.session === from) entry.info.session = to;
	}

	/** Calls back whenever a command starts, writes output, moves or ends; returns how to stop. */
	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Calls back as a command in the background ends; returns how to stop. */
	onEnd(listener: (command: BackgroundCommand) => void): () => void {
		this.#endListeners.add(listener);
		return () => this.#endListeners.delete(listener);
	}

	#changed(): void {
		clearTimeout(this.#outputTimer);
		this.#outputTimer = undefined;
		for (const listener of this.#listeners) listener();
	}

	/** Output changes a lot; the screens hear of it a few times a second at most. */
	#outputChanged(): void {
		if (this.#outputTimer) return;
		this.#outputTimer = setTimeout(() => this.#changed(), OUTPUT_CHANGE_MS);
		this.#outputTimer.unref();
	}

	/**
	 * Starts a command in the background, stopping it once its timeout passes, if it has one. One that fails to start at
	 * once is returned as failed, and its end is told to no one, since the caller says it did not start.
	 */
	start(spec: CommandSpec, timeoutSeconds?: number): BackgroundCommand {
		const id = `bg${this.#next++}`;
		if (!existsSync(spec.cwd)) {
			return {
				id,
				command: spec.command,
				cwd: spec.cwd,
				started: this.#now(),
				ended: this.#now(),
				state: "failed",
				error: `Working directory does not exist: ${spec.cwd}`,
				log: "",
				size: 0,
				moved: false,
				session: spec.session,
			};
		}
		const entry = this.#spawn(spec, id, false);
		if (timeoutSeconds !== undefined && entry.info.state === "running") {
			const timer = setTimeout(() => void this.stop(id, "timeout"), timeoutSeconds * 1000);
			timer.unref();
			void entry.ended.then(() => clearTimeout(timer));
		}
		this.#changed();
		return { ...entry.info };
	}

	/** Runs a command in the foreground, as pi's bash tool does, which you can move to the background. */
	runForeground(spec: CommandSpec, options: ForegroundOptions): ForegroundRun {
		let moved: (command: BackgroundCommand) => void = () => {};
		const movedPromise = new Promise<BackgroundCommand>((resolve) => {
			moved = resolve;
		});
		if (options.signal?.aborted) {
			return { done: Promise.reject(new Error("aborted")), moved: movedPromise };
		}
		if (!existsSync(spec.cwd)) {
			return {
				done: Promise.reject(new Error(`Working directory does not exist: ${spec.cwd}\nCannot execute bash commands.`)),
				moved: movedPromise,
			};
		}
		const entry = this.#spawn(spec, `fg${this.#foregroundNext++}`, true);
		let timedOut = false;
		const abort = () => {
			if (entry.info.state === "running" && entry.child?.pid) signalWhole(entry.child.pid, "SIGKILL");
		};
		const timer =
			options.timeout === undefined
				? undefined
				: setTimeout(() => {
						timedOut = true;
						abort();
					}, options.timeout * 1000);
		options.signal?.addEventListener("abort", abort, { once: true });
		const detach = () => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", abort);
		};
		entry.foreground = { onData: options.onData, detach, moved };
		const pid = entry.info.pid;
		const done = entry.ended.then(() => {
			const wasForeground = entry.foreground !== undefined;
			detach();
			if (wasForeground) this.#forget(entry);
			if (entry.info.error) throw new Error(entry.info.error);
			if (wasForeground && options.signal?.aborted) throw new Error("aborted");
			if (wasForeground && timedOut) throw new Error(`timeout:${options.timeout}`);
			return { exitCode: entry.info.exitCode ?? null };
		});
		return { done, moved: movedPromise, ...(pid === undefined ? {} : { pid }) };
	}

	/** Moves every command running in the foreground to the background; says which. */
	moveForegroundToBackground(): BackgroundCommand[] {
		const moved: BackgroundCommand[] = [];
		for (const entry of [...this.#entries.values()]) {
			const foreground = entry.foreground;
			if (!foreground || entry.info.state !== "running") continue;
			foreground.detach();
			entry.foreground = undefined;
			const id = `bg${this.#next++}`;
			const log = join(this.#dir, `${id}.log`);
			try {
				renameSync(entry.info.log, log);
				entry.info.log = log;
			} catch {}
			this.#entries.delete(entry.info.id);
			entry.info.id = id;
			entry.info.moved = true;
			this.#entries.set(id, entry);
			foreground.moved({ ...entry.info });
			moved.push({ ...entry.info });
		}
		if (moved.length > 0) this.#changed();
		return moved;
	}

	/** Whether a command runs in the foreground that you could move to the background. */
	hasForeground(): boolean {
		return [...this.#entries.values()].some((entry) => entry.foreground && entry.info.state === "running");
	}

	#spawn(spec: CommandSpec, id: string, foreground: boolean): Entry {
		mkdirSync(this.#dir, { recursive: true });
		const log = join(this.#dir, `${id}.log`);
		let end: () => void = () => {};
		const ended = new Promise<void>((resolve) => {
			end = resolve;
		});
		const entry: Entry = {
			info: {
				id,
				command: spec.command,
				cwd: spec.cwd,
				started: this.#now(),
				state: "running",
				log,
				size: 0,
				moved: false,
				session: spec.session,
			},
			decoder: new StringDecoder("utf8"),
			tail: "",
			read: 0,
			starting: true,
			ended,
			end,
		};
		if (foreground) entry.foreground = { detach: () => {}, moved: () => {} };
		this.#entries.set(id, entry);
		try {
			entry.fd = openSync(log, "w");
			entry.child = spawn(spec.shell.shell, [...spec.shell.args, spec.run ?? spec.command], {
				cwd: spec.cwd,
				env: spec.env,
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (error) {
			this.#finish(entry, { error: (error as Error).message });
			return entry;
		} finally {
			entry.starting = false;
		}
		if (entry.child.pid !== undefined) entry.info.pid = entry.child.pid;
		this.#watch(entry, entry.child);
		return entry;
	}

	#watch(entry: Entry, child: ChildProcess): void {
		let exited = false;
		let exitCode: number | null = null;
		let open = 2;
		let grace: NodeJS.Timeout | undefined;
		const finish = () => {
			clearTimeout(grace);
			child.stdout?.destroy();
			child.stderr?.destroy();
			const signal = child.signalCode;
			const code = exitCode ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1);
			this.#finish(entry, { exitCode: code });
		};
		const settle = () => {
			if (exited && open === 0) finish();
		};
		const onData = (data: Buffer) => {
			this.#append(entry, data);
			// Output still arriving after the shell exited holds the end back, so none of it is lost.
			if (exited) {
				clearTimeout(grace);
				grace = setTimeout(finish, EXIT_STDIO_GRACE_MS);
			}
		};
		for (const stream of [child.stdout, child.stderr]) {
			stream?.on("data", onData);
			stream?.once("end", () => {
				open--;
				settle();
			});
		}
		child.once("error", (error) => {
			if (!exited) this.#finish(entry, { error: error.message });
		});
		child.once("exit", (code) => {
			exited = true;
			exitCode = code;
			grace = setTimeout(finish, EXIT_STDIO_GRACE_MS);
			settle();
		});
	}

	#append(entry: Entry, data: Buffer): void {
		if (entry.info.state !== "running") return;
		if (entry.fd !== undefined) {
			try {
				writeSync(entry.fd, data);
			} catch {}
		}
		entry.info.size += data.length;
		entry.tail = (entry.tail + entry.decoder.write(data)).slice(-TAIL_CHARS);
		entry.foreground?.onData?.(data);
		if (!entry.foreground) this.#outputChanged();
	}

	#finish(entry: Entry, how: { exitCode?: number; error?: string }): void {
		if (entry.info.state !== "running") return;
		entry.tail = (entry.tail + entry.decoder.end()).slice(-TAIL_CHARS);
		if (entry.fd !== undefined) {
			try {
				closeSync(entry.fd);
			} catch {}
			entry.fd = undefined;
		}
		entry.info.ended = this.#now();
		if (how.error !== undefined) {
			entry.info.state = "failed";
			entry.info.error = how.error;
		} else if (entry.info.stoppedBy) {
			entry.info.state = "stopped";
			entry.info.exitCode = how.exitCode;
		} else {
			entry.info.state = "exited";
			entry.info.exitCode = how.exitCode;
		}
		entry.end();
		if (entry.foreground || entry.starting) return;
		this.#changed();
		for (const listener of this.#endListeners) listener({ ...entry.info });
		this.#forgetOldest();
	}

	/** Forgets the oldest ended commands beyond those it keeps, with their logs. */
	#forgetOldest(): void {
		const ended = [...this.#entries.values()].filter((entry) => !entry.foreground && entry.info.state !== "running");
		for (const entry of ended.slice(0, Math.max(0, ended.length - KEPT_ENDED))) this.#forget(entry);
	}

	#forget(entry: Entry): void {
		this.#entries.delete(entry.info.id);
		if (entry.info.log) rmSync(entry.info.log, { force: true });
	}

	/** The end of a command's output, as text. */
	tail(id: string): string {
		return this.#entries.get(id)?.tail ?? "";
	}

	/**
	 * The output the agent has not read yet, at most maxBytes of its end, and how many bytes before those it skips,
	 * which the log holds.
	 */
	readNew(id: string, maxBytes: number): { text: string; skipped: number } | undefined {
		const entry = this.#entries.get(id);
		if (!entry || entry.foreground) return undefined;
		const from = Math.max(entry.read, entry.info.size - maxBytes);
		const skipped = from - entry.read;
		const length = entry.info.size - from;
		entry.read = entry.info.size;
		if (length <= 0) return { text: "", skipped };
		const buffer = Buffer.alloc(length);
		let fd: number | undefined;
		try {
			fd = openSync(entry.info.log, "r");
			const got = readSync(fd, buffer, 0, length, from);
			return { text: buffer.subarray(0, got).toString("utf8"), skipped };
		} catch {
			return { text: entry.tail.slice(-maxBytes), skipped };
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	}

	/** Resolves once a command ends, wherever it runs; undefined for a command it does not know. */
	whenEnded(id: string): Promise<void> | undefined {
		return this.#entries.get(id)?.ended;
	}

	/** Waits until a command ends, a time passes or a signal aborts; says whether it ended. */
	async wait(id: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
		const entry = this.#entries.get(id);
		if (!entry || entry.foreground) return false;
		if (entry.info.state !== "running") return true;
		let timer: NodeJS.Timeout | undefined;
		let onAbort: (() => void) | undefined;
		const stopped = new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), timeoutMs);
			onAbort = () => resolve(false);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
		try {
			return await Promise.race([entry.ended.then(() => true as const), stopped]);
		} finally {
			clearTimeout(timer);
			if (onAbort) signal?.removeEventListener("abort", onAbort);
		}
	}

	/** Stops a command: asks it to end, and kills what is left of it a few seconds later. */
	async stop(id: string, by: StoppedBy): Promise<BackgroundCommand | undefined> {
		const entry = this.#entries.get(id);
		if (!entry || entry.foreground) return undefined;
		const pid = entry.child?.pid;
		if (entry.info.state === "running" && pid) {
			entry.info.stoppedBy = by;
			signalWhole(pid, "SIGTERM");
			const killer = setTimeout(() => signalWhole(pid, "SIGKILL"), STOP_GRACE_MS);
			await entry.ended;
			clearTimeout(killer);
		}
		return { ...entry.info };
	}

	/** Stops every running command, as the agent quits, waiting for them to end. */
	async stopAll(): Promise<void> {
		await Promise.all(this.list().map((command) => this.stop(command.id, "quit")));
	}

	/** Kills every command still running, at once, as the agent's process exits without a chance to wait. */
	killAll(): void {
		for (const entry of this.#entries.values()) {
			const pid = entry.child?.pid;
			if (entry.info.state === "running" && pid) signalWhole(pid, "SIGKILL");
		}
	}

	/** Removes the agent's logs, once it is done with them. */
	removeLogs(): void {
		rmSync(this.#dir, { recursive: true, force: true });
	}
}

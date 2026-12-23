// castro __run: the run wrapper, the program of a run's herdr pane (docs/phase-4-plan.md's step 1). It starts the run's
// command in the pane's terminal through macOS's script, so the command keeps its colors and takes your keys while its
// output also goes to a log the agent reads whole, whatever the pane's scrollback holds. It records the run's process,
// when it is ready and how it ended, and keeps the pane once the run ends, until it runs again or you close the pane.
// Others ask it to start, restart or stop the run by writing a request into the run's folder and sending it SIGUSR1.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, renameSync, statSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { duration, plainOutput } from "../background/describe.ts";
import { thisPackageDir } from "../setup/castro-package.ts";
import { debugMeetingDir } from "../socket-paths.ts";
import { answers, readyLine } from "./readiness.ts";
import {
	RECORD_FILE,
	REQUEST_FILE,
	type RequestedBy,
	type RunRecord,
	type RunRequest,
	type RunSpec,
	readJson,
	SPEC_FILE,
	writeJson,
} from "./records.ts";

/** The variable that names the run's folder to its wrapper. */
export const RUN_DIR_VARIABLE = "CASTRO_RUN_DIR";
/**
 * The variable that names the run's folder to its command, as a phone app's run writes what the debugger attaches by
 * there (src/phone/phone-run.ts).
 */
export const RUN_FOLDER_VARIABLE = "CASTRO_RUN_FOLDER";

/** How long a stopped run has to end before it is killed: docker compose takes up to 10 s to stop its containers. */
const STOP_GRACE_MS = 10_000;
/** How often the wrapper reads new output, and asks a port or an address whether it answers. */
const OUTPUT_POLL_MS = 200;
const ANSWER_POLL_MS = 1000;
/** The last part of a line the wrapper keeps while it waits for the line's end. */
const PARTIAL_LINE_CHARS = 4096;

export async function runWrapper(env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const dir = env[RUN_DIR_VARIABLE];
	if (!dir) throw new Error(`castro __run runs only in a run's pane, which names its folder in ${RUN_DIR_VARIABLE}`);
	const wrapper = new Wrapper(dir, commandEnvironment(env), env.HERDR_PANE_ID ?? env.CASTERM_PANE);
	wrapper.serve();
}

/** The environment the run's command gets: the pane's, without what tells the wrapper and herdr's plugin apart. */
function commandEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(([name]) => name !== RUN_DIR_VARIABLE && !name.startsWith("HERDR_PLUGIN_")),
	);
}

/**
 * The environment with what lets the debugger attach to the run's apps as they run (nvim/lua/castro/debug.lua):
 * - Node's inspector on a free port once it opens, rather than 9229, since the debugger opens it in a running Node app
 *   with SIGUSR1, and two apps on 9229 would clash; a run that chooses its own inspector, in NODE_OPTIONS or with
 *   --inspect on its command line, keeps it;
 * - Castro's Python hook first on PYTHONPATH, which starts debugpy in a running Python process on SIGINFO, with the
 *   folder where it meets the debugger.
 */
export function withDebuggerHooks(
	env: NodeJS.ProcessEnv,
	command: string,
	python: { hook: string; meeting: string } | undefined,
): NodeJS.ProcessEnv {
	const options = env.NODE_OPTIONS ?? "";
	const ownInspector = /--(inspect|debug)/.test(options) || /--inspect/.test(command);
	return {
		...env,
		...(ownInspector ? {} : { NODE_OPTIONS: options ? `${options} --inspect-port=0` : "--inspect-port=0" }),
		...(python
			? {
					PYTHONPATH: env.PYTHONPATH ? `${python.hook}:${env.PYTHONPATH}` : python.hook,
					CASTRO_DEBUG_DIR: python.meeting,
				}
			: {}),
	};
}

class Wrapper {
	readonly #dir: string;
	readonly #env: NodeJS.ProcessEnv;
	readonly #pane: string | undefined;
	#record: RunRecord | undefined;
	#child: ChildProcess | undefined;
	#stopping: { by: RequestedBy; then?: () => void } | undefined;
	#killTimer: NodeJS.Timeout | undefined;
	#pollTimer: NodeJS.Timeout | undefined;
	#answerTimer: NodeJS.Timeout | undefined;
	#offset = 0;
	#partial = "";
	#decoder = new StringDecoder("utf8");
	#readingKeys = false;

	constructor(dir: string, env: NodeJS.ProcessEnv, pane: string | undefined) {
		this.#dir = dir;
		this.#env = env;
		this.#pane = pane;
	}

	serve(): void {
		process.on("SIGUSR1", () => this.#handleRequest());
		for (const signal of ["SIGTERM", "SIGHUP"] as const) {
			process.on(signal, () => this.#quit());
		}
		this.#handleRequest();
	}

	/** Does what the run's request asks. */
	#handleRequest(): void {
		const request = readJson<RunRequest>(join(this.#dir, REQUEST_FILE));
		if (!request || request.id === this.#record?.request.id) return;
		if (request.action === "stop") {
			if (this.#child) this.#stop(request.by);
			this.#answered(request);
			return;
		}
		if (this.#child) {
			if (request.action === "start") this.#answered(request);
			else this.#stop(request.by, () => this.#start(request));
			return;
		}
		this.#start(request);
	}

	/** Records that a request needed nothing more, so whoever made it stops waiting. */
	#answered(request: RunRequest): void {
		if (!this.#record) return;
		this.#record.request = request;
		this.#write();
	}

	#start(request: RunRequest): void {
		this.#stopReadingKeys();
		const spec = readJson<RunSpec>(join(this.#dir, SPEC_FILE));
		if (!spec) {
			process.stderr.write(`[castro] This run has nothing to run: ${join(this.#dir, SPEC_FILE)} is missing.\n`);
			this.#readKeys();
			return;
		}
		const log = join(this.#dir, "output.log");
		const previousLog = join(this.#dir, "output.previous.log");
		if (existsSync(log)) renameSync(log, previousLog);
		this.#offset = 0;
		this.#partial = "";
		this.#decoder = new StringDecoder("utf8");
		const started = Date.now();
		this.#record = {
			name: spec.name,
			command: spec.command,
			cwd: spec.cwd,
			...(this.#pane ? { pane: this.#pane } : {}),
			wrapper: process.pid,
			generation: (this.#record?.generation ?? 0) + 1,
			state: "starting",
			started,
			...(spec.ready ? { ready: spec.ready } : {}),
			request,
			log,
			...(existsSync(previousLog) ? { previousLog } : {}),
		};
		process.stdout.write(`\x1b[2m[castro] ${spec.name}: $ ${spec.command}\x1b[0m\n`);
		// script runs the command on a terminal of its own, in a session of its own, and copies all it writes to the log
		// as it writes it; it ends with the command's status.
		const child = spawn("/usr/bin/script", ["-q", "-F", log, spec.shell.shell, ...spec.shell.args, spec.command], {
			cwd: spec.cwd,
			env: withDebuggerHooks(
				{ ...this.#env, ...spec.env, [RUN_FOLDER_VARIABLE]: this.#dir },
				spec.command,
				this.#python(),
			),
			stdio: "inherit",
		});
		this.#child = child;
		child.once("error", (error) => {
			process.stderr.write(`[castro] ${spec.name} did not start: ${error.message}\n`);
		});
		child.once("spawn", () => {
			if (!this.#record) return;
			this.#record.pid = child.pid;
			this.#record.state = "running";
			this.#write();
		});
		child.once("exit", (code, signal) => this.#ended(child, code, signal));
		this.#write();
		this.#watchOutput();
		this.#watchAnswer(spec);
	}

	/** Castro's Python hook and the folder where it meets the debugger, unless that folder cannot be made yours alone. */
	#python(): { hook: string; meeting: string } | undefined {
		try {
			return { hook: join(thisPackageDir(), "debugger", "python"), meeting: debugMeetingDir(this.#env) };
		} catch (error) {
			process.stderr.write(
				`[castro] Its Python processes run without the debugger's hook: ${(error as Error).message}\n`,
			);
			return undefined;
		}
	}

	#ended(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
		if (this.#child !== child) return;
		this.#child = undefined;
		clearTimeout(this.#killTimer);
		this.#readOutput();
		clearInterval(this.#pollTimer);
		clearInterval(this.#answerTimer);
		const record = this.#record;
		const stopping = this.#stopping;
		this.#stopping = undefined;
		if (record) {
			const exitCode = code ?? 128 + (signal ? (constants.signals[signal] ?? 0) : 0);
			record.ended = Date.now();
			record.exitCode = exitCode;
			record.state = stopping ? "stopped" : "exited";
			if (stopping) record.stoppedBy = stopping.by;
			delete record.pid;
			this.#write();
			const took = duration(record.ended - record.started);
			const how = stopping
				? `stopped ${stopping.by === "you" ? "by you" : "by the agent"} after ${took}`
				: `exited with code ${exitCode} after ${took}`;
			if (!stopping?.then) {
				process.stdout.write(`\n\x1b[2m[castro] ${record.name} ${how}. r runs it again, q closes this pane.\x1b[0m\n`);
			}
		}
		if (stopping?.then) stopping.then();
		else this.#readKeys();
	}

	/** Stops the run's command: its process group gets SIGTERM, and SIGKILL if it has not ended in time. */
	#stop(by: RequestedBy, then?: () => void): void {
		const child = this.#child;
		if (!child?.pid) {
			then?.();
			return;
		}
		this.#stopping = { by, ...(then ? { then } : {}) };
		const group = commandGroup(child.pid);
		signalWhole(group, "SIGTERM");
		this.#killTimer = setTimeout(() => signalWhole(group, "SIGKILL"), STOP_GRACE_MS);
	}

	/** Stops the run and ends, as the pane closes. */
	#quit(): void {
		const child = this.#child;
		if (!child?.pid) process.exit(0);
		this.#stop("you", () => process.exit(0));
		child.once("exit", () => process.exit(0));
	}

	/** Reads the run's new output as it writes it, to tell when it is ready. */
	#watchOutput(): void {
		clearInterval(this.#pollTimer);
		this.#pollTimer = setInterval(() => this.#readOutput(), OUTPUT_POLL_MS);
	}

	#readOutput(): void {
		const record = this.#record;
		if (!record || record.readyAt) return;
		let fd: number;
		try {
			fd = openSync(record.log, "r");
		} catch {
			return;
		}
		try {
			const size = statSync(record.log).size;
			const buffer = Buffer.alloc(64 * 1024);
			while (this.#offset < size) {
				const read = readSync(fd, buffer, 0, buffer.length, this.#offset);
				if (read <= 0) break;
				this.#offset += read;
				this.#takeOutput(this.#decoder.write(buffer.subarray(0, read)));
				if (record.readyAt) break;
			}
		} finally {
			closeSync(fd);
		}
	}

	#takeOutput(text: string): void {
		const lines = plainOutput(this.#partial + text).split("\n");
		this.#partial = (lines.pop() ?? "").slice(-PARTIAL_LINE_CHARS);
		const record = this.#record;
		if (!record || (record.ready && !("log" in record.ready))) return;
		// A server's address line may come without a line's end until more output arrives, so the partial line counts too.
		if ([...lines, this.#partial].some((line) => readyLine(line, record.ready))) this.#nowReady();
	}

	/** Asks the run's port or address whether it answers, until it does or the run ends. */
	#watchAnswer(spec: RunSpec): void {
		clearInterval(this.#answerTimer);
		const ready = spec.ready;
		if (!ready || "log" in ready) return;
		let asking = false;
		this.#answerTimer = setInterval(() => {
			if (asking || this.#record?.readyAt || !this.#child) return;
			asking = true;
			void answers(ready)
				.then((answered) => {
					if (answered && this.#child) this.#nowReady();
				})
				.finally(() => {
					asking = false;
				});
		}, ANSWER_POLL_MS);
	}

	#nowReady(): void {
		const record = this.#record;
		if (!record || record.readyAt) return;
		record.readyAt = Date.now();
		record.state = "ready";
		clearInterval(this.#answerTimer);
		this.#write();
	}

	/** Once the run ended: r runs it again and q, or Ctrl+C, closes the pane. */
	#readKeys(): void {
		const input = process.stdin;
		if (this.#readingKeys || !input.isTTY) return;
		this.#readingKeys = true;
		input.setRawMode(true);
		input.resume();
		input.on("data", this.#onKey);
	}

	#stopReadingKeys(): void {
		if (!this.#readingKeys) return;
		this.#readingKeys = false;
		const input = process.stdin;
		input.off("data", this.#onKey);
		input.setRawMode(false);
		input.pause();
	}

	readonly #onKey = (data: Buffer): void => {
		const key = data.toString("utf8");
		if (key === "r" || key === "R") {
			this.#start({ id: `key-${Date.now()}`, action: "restart", by: "you" });
		} else if (key === "q" || key === "Q" || key === "\x03" || key === "\x04") {
			process.exit(0);
		}
	};

	#write(): void {
		if (this.#record) writeJson(join(this.#dir, RECORD_FILE), this.#record);
	}
}

/**
 * The process group of the command script runs: script makes its child the leader of a session of its own, on
 * script's own terminal, so the command's group is that child's; until script has made it, script's own.
 */
function commandGroup(scriptPid: number): number {
	const listed = spawnSync("/usr/bin/pgrep", ["-P", String(scriptPid)], { encoding: "utf8" }).stdout ?? "";
	const child = Number(listed.split("\n")[0]);
	return Number.isInteger(child) && child > 0 ? child : scriptPid;
}

/**
 * Sends a process group a signal that reaches all of it before any of it goes on, as background commands are stopped:
 * macOS signals a group's processes one by one.
 */
function signalWhole(group: number, signal: NodeJS.Signals): void {
	for (const each of ["SIGSTOP", signal, "SIGCONT"] as const) {
		try {
			process.kill(-group, each);
		} catch {}
	}
}

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { keysPaths } from "../../src/keymap/places.ts";
import { endProcessesUnder } from "./processes.ts";
import { type TerminalOptions, TerminalSession } from "./terminal.ts";
import { throwawayFolder } from "./throwaway-folders.ts";

/**
 * How long castro may take to show Castro's footer, which only bounds a hang: half a second on an idle Mac, but over 30
 * seconds on a loaded Intel runner.
 */
export const STARTUP_MS = 60_000;
/**
 * How long installing Castro from a folder may take, its plugins seeded, which only bounds a hang: on CI's Intel Macs,
 * with other test files running, one has taken over two minutes.
 */
export const INSTALL_MS = 180_000;
/** What the message box shows at its edge once an agent is ready for what you type: how full its context is. */
export const AGENT_READY = "% full";

export interface RunResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

export interface RunOptions {
	env?: Record<string, string>;
	/** Only bounds a hang, so a run on a loaded machine, such as CI's Intel runner, has ample time. */
	timeoutMs?: number;
}

const RUN_TIMEOUT_MS = 90_000;

/**
 * A throwaway home folder and working folder for one test's castro runs.
 * castro gets none of the developer's environment, so their accounts, settings and herdr session never reach it.
 * The one-time question about Castro's places in WezTerm's and herdr's configuration is answered no, as the import
 * offer finds no pi setup, so only the tests of it see it.
 */
export class CastroSandbox {
	readonly root: string;
	readonly home: string;
	readonly cwd: string;
	/** Castro's settings folder for pi, under the throwaway home. */
	readonly agentDir: string;
	readonly env: Record<string, string>;
	readonly #launcher: string;

	constructor(castroPackage: string) {
		this.#launcher = join(castroPackage, "bin", "castro.js");
		this.root = throwawayFolder("s");
		this.home = join(this.root, "home");
		this.cwd = join(this.root, "work");
		this.agentDir = join(this.home, ".castro", "agent");
		const temp = join(this.root, "tmp");
		for (const dir of [this.home, this.cwd, temp]) mkdirSync(dir, { recursive: true });
		answerPlacesQuestion(this.home);
		this.env = {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: this.home,
			TMPDIR: temp,
			LANG: "en_US.UTF-8",
			// No network and no telemetry from tests, and Castro's releases from a stand-in for GitHub or nowhere.
			PI_OFFLINE: "1",
			PI_TELEMETRY: "0",
			CASTRO_RELEASES_URL: "http://127.0.0.1:1",
			// Where the debugger meets the processes it debugs, in place of the user's folder under /tmp.
			CASTRO_DEBUG_DIR: join(this.root, "debug"),
		};
	}

	/** Runs castro without a terminal, as a script would. */
	run(args: string[], options: RunOptions = {}): Promise<RunResult> {
		return this.exec(process.execPath, [this.#launcher, ...args], options);
	}

	/** The end of Castro's log, which says how far a command that never finished got. */
	#logTail(): string {
		const log = join(this.home, ".castro", "logs", "castro.log");
		if (!existsSync(log)) return "Castro's log is empty.";
		return `The end of Castro's log:\n${readFileSync(log, "utf8").split("\n").slice(-30).join("\n")}`;
	}

	/** Runs a command without a terminal, in the sandbox's working folder and environment. */
	exec(command: string, args: string[], { env, timeoutMs = RUN_TIMEOUT_MS }: RunOptions = {}): Promise<RunResult> {
		const child = spawn(command, args, {
			cwd: this.cwd,
			env: { ...this.env, ...env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (data: string) => {
			stdout += data;
		});
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				reject(
					new Error(
						`${command} ${args.join(" ")} did not finish in ${timeoutMs} ms\n${stdout}\n${stderr}\n${this.#logTail()}`,
					),
				);
			}, timeoutMs);
			child.on("error", reject);
			child.on("close", (status) => {
				clearTimeout(timer);
				resolve({ status, stdout, stderr });
			});
		});
	}

	/**
	 * Runs castro in pi's RPC mode, sending each command once the one before it has its response, and returns the
	 * responses. pi's RPC mode stops when its input ends, so the input stays open until the last response.
	 */
	async rpc(
		args: string[],
		commands: ({ type: string } & Record<string, unknown>)[],
		{ env, timeoutMs = RUN_TIMEOUT_MS }: RunOptions = {},
	): Promise<{ responses: Record<string, unknown>[]; stderr: string }> {
		const child = spawn(process.execPath, [this.#launcher, "--mode", "rpc", ...args], {
			cwd: this.cwd,
			env: { ...this.env, ...env },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		const exited = new Promise<void>((resolve) => child.on("close", () => resolve()));
		const responses: Record<string, unknown>[] = [];
		const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		try {
			for (const [index, command] of commands.entries()) {
				const id = `castro-test-${index}`;
				child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
				for (;;) {
					const line = await lines.next();
					if (line.done) throw new Error(`castro stopped before answering ${command.type}\n${stderr}`);
					const message = JSON.parse(line.value) as Record<string, unknown>;
					if (message.type !== "response" || message.id !== id) continue;
					responses.push(message);
					break;
				}
			}
		} finally {
			child.stdin.end();
			await exited;
			clearTimeout(timer);
		}
		return { responses, stderr };
	}

	/**
	 * Starts castro in a terminal, as you would. A test types once the screen shows AGENT_READY, waiting up to STARTUP_MS:
	 * pi's own footer and the loaded resources show while startup goes on, when pi puts a message sent back into the
	 * editor.
	 */
	startTerminal(
		args: string[],
		{ env, pictures }: Pick<RunOptions, "env"> & Pick<TerminalOptions, "pictures"> = {},
	): TerminalSession {
		return TerminalSession.start(process.execPath, [this.#launcher, ...args], {
			cwd: this.cwd,
			env: { ...this.env, ...env },
			pictures,
		});
	}

	/**
	 * Removes the sandbox's thousands of files without blocking the event loop, where the commands of concurrent tests
	 * report their output and exit: a test that cannot see them for the length of its timeout fails.
	 */
	async dispose(): Promise<void> {
		// What the castro it ran left running from its folders, as an editor server or a debug adapter, would write into
		// them and outlive the test.
		await endProcessesUnder(this.root);
		// A castro stopped by the test may still be writing its last files for a moment.
		await rm(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

/** Records that the one-time question about Castro's places in WezTerm's and herdr's configuration was answered no. */
export function answerPlacesQuestion(home: string): void {
	const state = keysPaths(home).state;
	mkdirSync(dirname(state), { recursive: true });
	writeFileSync(state, `${JSON.stringify({ places: "declined" })}\n`);
}

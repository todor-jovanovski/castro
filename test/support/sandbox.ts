import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TerminalSession } from "./terminal.ts";

export interface RunResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

export interface RunOptions {
	env?: Record<string, string>;
	timeoutMs?: number;
}

/**
 * A throwaway home folder and working folder for one test's castro runs.
 * castro gets none of the developer's environment, so their accounts, settings and herdr session never reach it.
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
		this.root = realpathSync(mkdtempSync(join(tmpdir(), "castro-sandbox-")));
		this.home = join(this.root, "home");
		this.cwd = join(this.root, "work");
		this.agentDir = join(this.home, ".castro", "agent");
		const temp = join(this.root, "tmp");
		for (const dir of [this.home, this.cwd, temp]) mkdirSync(dir, { recursive: true });
		this.env = {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: this.home,
			TMPDIR: temp,
			LANG: "en_US.UTF-8",
			// No network and no telemetry from tests.
			PI_OFFLINE: "1",
			PI_TELEMETRY: "0",
		};
	}

	/** Runs castro without a terminal, as a script would. */
	run(args: string[], options: RunOptions = {}): Promise<RunResult> {
		return this.exec(process.execPath, [this.#launcher, ...args], options);
	}

	/** Runs a command without a terminal, in the sandbox's working folder and environment. */
	exec(command: string, args: string[], { env, timeoutMs = 30_000 }: RunOptions = {}): Promise<RunResult> {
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
				reject(new Error(`${command} ${args.join(" ")} did not finish in ${timeoutMs} ms\n${stdout}\n${stderr}`));
			}, timeoutMs);
			child.on("error", reject);
			child.on("close", (status) => {
				clearTimeout(timer);
				resolve({ status, stdout, stderr });
			});
		});
	}

	/** Starts castro in a terminal, as you would. */
	startTerminal(args: string[], { env }: Pick<RunOptions, "env"> = {}): TerminalSession {
		return TerminalSession.start(process.execPath, [this.#launcher, ...args], {
			cwd: this.cwd,
			env: { ...this.env, ...env },
		});
	}

	dispose(): void {
		// A castro stopped by the test may still be writing its last files for a moment.
		rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

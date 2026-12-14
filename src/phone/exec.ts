// Running the programs that reach phones, adb, xcrun and AXe, with their output gathered: a phone's commands take a
// timeout, since a device that stops answering would otherwise hold the agent's tool forever.
import { spawn } from "node:child_process";

export interface ExecResult {
	code: number | null;
	stdout: Buffer;
	stderr: string;
	/** Whether the program is not installed. */
	missing: boolean;
	/** Whether it was stopped for taking too long. */
	timedOut: boolean;
}

export interface ExecOptions {
	timeoutMs?: number;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	/** What goes to its standard input. */
	input?: string;
}

export type Exec = (program: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

const DEFAULT_TIMEOUT_MS = 30_000;

export const exec: Exec = (program, args, options = {}) =>
	new Promise((resolve) => {
		const child = spawn(program, args, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
		});
		const chunks: Buffer[] = [];
		let stderr = "";
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.stderr?.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		if (options.input !== undefined) child.stdin?.end(options.input);
		child.once("error", (error: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			resolve({
				code: null,
				stdout: Buffer.concat(chunks),
				stderr: error.message,
				missing: error.code === "ENOENT",
				timedOut,
			});
		});
		child.once("close", (code) => {
			clearTimeout(timer);
			resolve({ code, stdout: Buffer.concat(chunks), stderr, missing: false, timedOut });
		});
	});

/** A command's output as text, or an error that says what failed and why. */
export async function checked(
	run: Exec,
	program: string,
	args: readonly string[],
	options?: ExecOptions,
): Promise<string> {
	const result = await run(program, args, options);
	const shown = `${program.split("/").at(-1)} ${args.join(" ")}`;
	if (result.missing) throw new Error(`${program} is not installed`);
	if (result.timedOut)
		throw new Error(`${shown} did not finish within ${(options?.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000} s`);
	if (result.code !== 0) {
		const why = (result.stderr.trim() || result.stdout.toString("utf8").trim()).split("\n").slice(-3).join("\n");
		throw new Error(`${shown} failed${why ? `: ${why}` : ""}`);
	}
	return result.stdout.toString("utf8");
}

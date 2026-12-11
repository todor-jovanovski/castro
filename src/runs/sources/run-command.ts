// The commands discovery runs to read a source only a tool reads well, such as just and docker compose.
import { spawn } from "node:child_process";

export interface CommandOutput {
	code: number | null;
	stdout: string;
	stderr: string;
	/** Whether the program is not installed. */
	missing: boolean;
}

export type Run = (program: string, args: string[], cwd: string) => Promise<CommandOutput>;

/** How long a source's command may take before discovery goes on without it. */
const TIMEOUT_MS = 15_000;

/** Runs a program in an environment and gathers its output, never failing. */
export function commandRunner(env: NodeJS.ProcessEnv): Run {
	return (program, args, cwd) =>
		new Promise((resolve) => {
			const child = spawn(program, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: TIMEOUT_MS });
			let stdout = "";
			let stderr = "";
			child.stdout.setEncoding("utf8").on("data", (data: string) => {
				stdout += data;
			});
			child.stderr.setEncoding("utf8").on("data", (data: string) => {
				stderr += data;
			});
			child.once("error", (error: NodeJS.ErrnoException) =>
				resolve({ code: null, stdout, stderr: error.message, missing: error.code === "ENOENT" }),
			);
			child.once("close", (code) => resolve({ code, stdout, stderr, missing: false }));
		});
}

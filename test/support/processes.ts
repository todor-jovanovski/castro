// The processes a test leaves running in its folders, which it ends before it removes them, and stand-ins for castro's
// own.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { PROCESS_TITLE } from "../../src/setup/running.ts";

const execFileAsync = promisify(execFile);

/**
 * Kills every process whose command line runs from a folder, such as an editor server, and waits for them to end.
 * castro's own processes show a title of their own instead, and end with the panes herdr ends.
 */
export async function endProcessesUnder(folder: string): Promise<void> {
	const { stdout } = await execFileAsync("/bin/ps", ["-axo", "pid=,command="]);
	const pids = stdout.split("\n").flatMap((line) => {
		const match = /^\s*(\d+)\s+(.*)$/.exec(line);
		const pid = Number(match?.[1]);
		return match?.[2]?.includes(`${folder}/`) && pid !== process.pid ? [pid] : [];
	});
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	for (const pid of pids) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	const deadline = Date.now() + 5000;
	while (pids.some(alive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * A process with the title castro gives its own, as an agent or a castro editor that runs, once it has the title: on a
 * loaded runner, Node can take longer to start than any fixed wait.
 */
export async function startTitledAsCastro(): Promise<ChildProcess> {
	const castro = spawn(
		process.execPath,
		["-e", `process.title = ${JSON.stringify(PROCESS_TITLE)}; console.log("titled"); setInterval(() => {}, 1000)`],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	await new Promise<void>((resolve, reject) => {
		castro.stdout?.once("data", () => resolve());
		castro.once("exit", (code, signal) =>
			reject(new Error(`It exited before taking castro's title: ${code ?? signal}`)),
		);
	});
	return castro;
}

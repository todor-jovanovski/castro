// castro editor: attaches an editor, in this terminal, to the editor server of the workspace it runs in, starting the
// editor server if needed. Closing the editor leaves the editor server running.
import { spawn } from "node:child_process";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { ensureEditorServer } from "../editor/server.ts";
import { workspaceOf } from "../editor/workspace.ts";

const USAGE =
	"Usage: castro editor\nOpens the editor on the editor server of the workspace you are in, starting it if needed.";

export async function runEditor(args: string[]): Promise<void> {
	if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
		console.log(USAGE);
		return;
	}
	if (args.length > 0) {
		console.error(USAGE);
		process.exitCode = 2;
		return;
	}
	const runtime = thisCastroRuntime();
	const record = await ensureEditorServer(workspaceOf(process.cwd()), runtime);
	// The editor is only a window onto the editor server, so it needs no configuration of its own.
	const editor = spawn(runtime.neovim, ["--clean", "--server", record.socket, "--remote-ui"], { stdio: "inherit" });
	const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
		editor.once("exit", (exitCode, exitSignal) => resolve([exitCode, exitSignal])),
	);
	process.exitCode = code ?? (signal ? 1 : 0);
}

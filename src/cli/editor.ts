// castro editor: attaches an editor, in this terminal, to the editor server of the workspace it runs in, starting the
// editor server if needed. Closing the editor leaves the editor server running.
import { spawn } from "node:child_process";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { type EditorServerRecord, type EditorServerRuntime, ensureEditorServer } from "../editor/server.ts";
import { workspaceOf } from "../editor/workspace.ts";
import { log } from "../log.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";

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
	// This version's files must stay while it starts the editor server, until the editor server's record keeps them.
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	let runtime: EditorServerRuntime;
	let record: EditorServerRecord;
	try {
		runtime = thisCastroRuntime();
		record = await ensureEditorServer(workspaceOf(process.cwd()), runtime);
	} catch (error) {
		console.error(`castro editor: ${(error as Error).message}`);
		log("editor", `castro editor in ${process.cwd()} failed: ${(error as Error).message}`);
		process.exitCode = 1;
		return;
	}
	// The editor is only a window onto the editor server, so it needs no configuration of its own.
	const editor = spawn(runtime.neovim, ["--clean", "--server", record.socket, "--remote-ui"], { stdio: "inherit" });
	const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
		editor.once("exit", (exitCode, exitSignal) => resolve([exitCode, exitSignal])),
	);
	process.exitCode = code ?? (signal ? 1 : 0);
}

// castro editor [<file>[:line[:column]]]: attaches an editor, in this terminal, to the editor server of the workspace
// it runs in, starting the editor server if needed, after opening the file there as a link click does. Closing the
// editor leaves the editor server running. In a herdr pane it names the herdr workspace it uses the editor server for,
// and records the pane, so the herdr plugin brings the editor back there after herdr restarts.
import { spawn } from "node:child_process";
import { kindOf, type OpenTarget, openInEditorServer, openWithDefaultApp, parseFileArgument } from "../editor/open.ts";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { type EditorServerRecord, type EditorServerRuntime, ensureEditorServer } from "../editor/server.ts";
import { workspaceOf } from "../editor/workspace.ts";
import { type EditorPaneRecord, forgetEditorPane, recordEditorPane } from "../herdr/editor-pane-records.ts";
import { herdrPlace } from "../herdr/place.ts";
import { log } from "../log.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";

const USAGE = `Usage: castro editor [<file>[:line[:column]]]
Opens the editor on the editor server of the workspace you are in, starting it if needed.
With a file, it first opens the file there at its line and column, as a Ctrl+click on a link to it does: a folder in the
file explorer, and a file the editor cannot show, such as an image, in its default app.`;

export async function runEditor(args: string[]): Promise<void> {
	if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
		console.log(USAGE);
		return;
	}
	const files = args[0] === "--" ? args.slice(1) : args;
	if (files.length > 1 || (files === args && files[0]?.startsWith("-"))) {
		console.error(USAGE);
		process.exitCode = 2;
		return;
	}
	// This version's files must stay while it starts the editor server, until the editor server's record keeps them.
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	const cwd = process.cwd();
	const target = files[0] === undefined ? undefined : parseFileArgument(files[0], cwd);
	const place = await herdrPlace();
	let runtime: EditorServerRuntime;
	let record: EditorServerRecord;
	try {
		runtime = thisCastroRuntime();
		record = await ensureEditorServer(
			workspaceOf(cwd),
			runtime,
			place && { session: place.session, workspace: place.workspace },
		);
		if (target) await open(record, target);
	} catch (error) {
		console.error(`castro editor: ${(error as Error).message}`);
		log("editor", `castro editor in ${cwd} failed: ${(error as Error).message}`);
		process.exitCode = 1;
		return;
	}
	const pane: EditorPaneRecord | undefined = place && {
		session: place.session,
		pane: place.pane,
		cwd,
		ownsPane: place.ownsPane,
		pid: process.pid,
		at: Date.now(),
	};
	if (pane) recordEditorPane(pane);
	// The editor is only a window onto the editor server, so it needs no configuration of its own.
	const editor = spawn(runtime.neovim, ["--clean", "--server", record.socket, "--remote-ui"], { stdio: "inherit" });
	const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
		editor.once("exit", (exitCode, exitSignal) => resolve([exitCode, exitSignal])),
	);
	// An editor you quit ends Neovim cleanly and is not brought back. One that herdr's restart ended is: Neovim catches the
	// hangup and exits with status 1, which this castro, whose own hangup ends it too, may still see.
	if (pane && code === 0) forgetEditorPane(pane);
	else if (pane)
		log("editor", `the editor in ${pane.pane} ended (${code ?? signal}), so herdr's next start brings it back`);
	process.exitCode = code ?? (signal ? 1 : 0);
}

async function open(record: EditorServerRecord, target: OpenTarget): Promise<void> {
	const kind = kindOf(target.path);
	if (kind === "other") await openWithDefaultApp(target.path);
	else await openInEditorServer(record.socket, target, kind);
}

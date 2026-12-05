// Opening a file of Castro's own, such as a task's state or an idea, in the editor of the workspace the agent works in,
// for you to edit: in herdr it goes to that herdr workspace's editor, as a link click does, opening one where there is
// none; elsewhere it opens the file in the workspace's editor server, which castro editor shows.
import { openInEditorServer } from "../editor/open.ts";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { ensureEditorServer } from "../editor/server.ts";
import { folderOnly, workspaceOf } from "../editor/workspace.ts";
import { HerdrApi } from "../herdr/api.ts";
import { showEditor } from "../herdr/editor-pane.ts";
import { herdrPlace } from "../herdr/place.ts";
import { log } from "../log.ts";

/** Opens a file in the workspace's editor; says what you should know, if anything. */
export async function openInWorkspaceEditor(cwd: string, path: string): Promise<string | undefined> {
	const runtime = thisCastroRuntime();
	const place = await herdrPlace();
	if (place) {
		const api = new HerdrApi(place.session);
		const said = await showEditor({
			api,
			context: { workspace_id: place.workspace, focused_pane_id: place.pane, focused_pane_cwd: cwd },
			runtime,
			beside: false,
			open: { target: { path }, kind: "text" },
		});
		log("agent", `opened ${path} for you to edit, and ${said}`);
		return undefined;
	}
	let workspace: ReturnType<typeof workspaceOf>;
	try {
		workspace = workspaceOf(cwd);
	} catch {
		workspace = folderOnly(cwd);
	}
	const server = await ensureEditorServer(workspace, runtime, undefined);
	await openInEditorServer(server.socket, { path }, "text");
	log("agent", `opened ${path} for you to edit in the editor server of ${workspace.root}`);
	return "Opened it in this workspace's editor; castro editor in another terminal shows it";
}

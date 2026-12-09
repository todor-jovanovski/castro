// Opening a file of Castro's own, such as a task's state or an idea, a review of the agent's work or a proposed edit, in
// the editor of the workspace the agent works in: in herdr it goes to that herdr workspace's editor, as a link click
// does, opening one where there is none; elsewhere it opens in the workspace's editor server, which castro editor shows.
import {
	openInEditorServer,
	openProposedEditInEditorServer,
	openReviewInEditorServer,
	type ProposedEditSpec,
	type ReviewSpec,
} from "../editor/open.ts";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { ensureEditorServer } from "../editor/server.ts";
import { folderOnly, workspaceOf } from "../editor/workspace.ts";
import { HerdrApi } from "../herdr/api.ts";
import { showEditor } from "../herdr/editor-pane.ts";
import { herdrPlace } from "../herdr/place.ts";
import { log } from "../log.ts";

/** What to open in the editor: a file, or something shown in its editor server, by what it is for Castro's log. */
type Opening = { path: string } | { what: string; show: (socket: string) => Promise<void> };

/** Opens a file or a view in the workspace's editor; says what you should know, if anything. */
async function openInEditor(cwd: string, opening: Opening): Promise<string | undefined> {
	const what = "path" in opening ? opening.path : opening.what;
	const runtime = thisCastroRuntime();
	const place = await herdrPlace();
	if (place) {
		const api = new HerdrApi(place.session);
		const said = await showEditor({
			api,
			context: { workspace_id: place.workspace, focused_pane_id: place.pane, focused_pane_cwd: cwd },
			runtime,
			beside: false,
			...("path" in opening ? { open: { target: { path: opening.path }, kind: "text" } } : { show: opening.show }),
		});
		log("agent", `opened ${what} in the editor, and ${said}`);
		return undefined;
	}
	let workspace: ReturnType<typeof workspaceOf>;
	try {
		workspace = workspaceOf(cwd);
	} catch {
		workspace = folderOnly(cwd);
	}
	const server = await ensureEditorServer(workspace, runtime, undefined);
	if ("path" in opening) await openInEditorServer(server.socket, { path: opening.path }, "text");
	else await opening.show(server.socket);
	log("agent", `opened ${what} in the editor server of ${workspace.root}`);
	return "Opened it in this workspace's editor; castro editor in another terminal shows it";
}

/** Opens a file in the workspace's editor, for you to edit; says what you should know, if anything. */
export function openInWorkspaceEditor(cwd: string, path: string): Promise<string | undefined> {
	return openInEditor(cwd, { path });
}

/** Opens a review of the agent's work in the workspace's editor; says what you should know, if anything. */
export function reviewInWorkspaceEditor(cwd: string, review: ReviewSpec): Promise<string | undefined> {
	return openInEditor(cwd, {
		what: `the review of ${review.label}`,
		show: (socket) => openReviewInEditorServer(socket, review),
	});
}

/** Opens a proposed edit in the workspace's editor, for you to change; says what you should know, if anything. */
export function proposedEditInWorkspaceEditor(cwd: string, edit: ProposedEditSpec): Promise<string | undefined> {
	return openInEditor(cwd, {
		what: `the proposed edit to ${edit.shown}`,
		show: (socket) => openProposedEditInEditorServer(socket, edit),
	});
}

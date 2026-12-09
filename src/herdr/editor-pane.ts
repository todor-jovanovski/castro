// The editor pane (the spec's "Processes"): a herdr workspace shows its editor in one pane, found by what it runs, a
// Neovim attached to one of Castro's editor servers, wherever you moved it, so a castro editor you typed yourself
// counts too. Opening the editor focuses that pane, or opens one in a tab of its own named "editor"; opening it beside
// moves it into a split beside the pane you are in, or opens one there, and sends one already beside you back to a tab
// of its own. A link click opens the file in the editor of the herdr workspace it was clicked in, whichever checkout
// holds the file, so it never starts a second editor server.
import {
	type OpenTarget,
	openInEditorServer,
	openReviewInEditorServer,
	type ReviewSpec,
	runEditorAction,
} from "../editor/open.ts";
import {
	type EditorServerRecord,
	type EditorServerRuntime,
	ensureEditorServer,
	liveEditorServers,
} from "../editor/server.ts";
import { type Workspace, workspaceOf } from "../editor/workspace.ts";
import type { HerdrApi, HerdrPane, HerdrPluginContext } from "./api.ts";
import { EDITOR_PANE_ENTRYPOINT, HERDR_PLUGIN_ID } from "./place.ts";

/** The tab an editor pane opened on its own is named. */
export const EDITOR_TAB = "editor";

/** The editor server a process is an editor of, by its socket, if it is one: a Neovim with --remote-ui --server. */
export function editorSocketOf(argv: readonly string[]): string | undefined {
	if (!/(^|\/)nvim$/.test(argv[0] ?? "") || !argv.includes("--remote-ui")) return undefined;
	const server = argv.indexOf("--server");
	return server === -1 ? undefined : argv[server + 1];
}

export interface EditorPane {
	pane: HerdrPane;
	server: EditorServerRecord;
}

/** The panes that show an editor, with the socket of the editor server it is attached to. */
export async function editorsShown(
	api: HerdrApi,
	panes: readonly HerdrPane[],
): Promise<{ pane: HerdrPane; socket: string }[]> {
	const found = await Promise.all(
		panes.map(async (pane) => {
			const info = await api.processInfo(pane.pane_id).catch(() => undefined);
			for (const process of info?.foreground_processes ?? []) {
				const socket = editorSocketOf(process.argv ?? []);
				if (socket) return { pane, socket };
			}
			return undefined;
		}),
	);
	return found.filter((shown) => shown !== undefined);
}

/** The panes of a herdr workspace, given as its panes, that show an editor attached to a live editor server. */
async function editorPanes(
	api: HerdrApi,
	panes: readonly HerdrPane[],
	servers: readonly EditorServerRecord[],
): Promise<EditorPane[]> {
	return (await editorsShown(api, panes)).flatMap(({ pane, socket }) => {
		const server = servers.find((record) => record.socket === socket);
		return server ? [{ pane, server }] : [];
	});
}

export interface ShowEditorOptions {
	api: HerdrApi;
	context: HerdrPluginContext;
	runtime: EditorServerRuntime;
	/** Beside the pane you are in, or back in a tab of its own if it is beside you already, rather than where it is. */
	beside: boolean;
	/** What to open in it first. */
	open?: { target: OpenTarget; kind: "text" | "folder" };
	/** The action to run in it first, as a global shortcut's search opens its picker there. */
	action?: string;
	/** A review of the agent's work to open in it first. */
	review?: ReviewSpec;
}

/** Shows the herdr workspace's editor, as its actions and the link handler do, and says how, for Castro's log. */
export async function showEditor({
	api,
	context,
	runtime,
	beside,
	open,
	action,
	review,
}: ShowEditorOptions): Promise<string> {
	const herdrWorkspace = context.workspace_id;
	if (!herdrWorkspace) throw new Error("herdr named no workspace to open the editor in");
	const here = folderWorkspace(context.focused_pane_cwd ?? context.workspace_cwd, runtime.home);
	const panes = await api.panes(herdrWorkspace);
	const editors = await editorPanes(api, panes, liveEditorServers(runtime.home));
	const existing = editors.find(({ server }) => server.workspace === here?.root) ?? editors[0];
	const workspace = existing ? workspaceOf(existing.server.workspace, runtime.home) : here;
	if (!workspace) throw new Error("herdr named no folder to open the editor on");
	const server = await ensureEditorServer(workspace, runtime, { session: api.socket, workspace: herdrWorkspace });
	if (open) await openInEditorServer(server.socket, open.target, open.kind);
	if (action) await runEditorAction(server.socket, action);
	if (review) await openReviewInEditorServer(server.socket, review);
	// The editor server it showed may have stopped since, taking that editor with it, and its next one listens at the
	// same socket.
	if (existing && existing.server.pid === server.pid) return showPane(api, existing.pane, panes, context, beside);
	return openPane(api, context, workspace, beside);
}

/** The workspace a folder belongs to, if herdr named one that is still there. */
export function folderWorkspace(folder: string | undefined, home: string): Workspace | undefined {
	if (!folder) return undefined;
	try {
		return workspaceOf(folder, home);
	} catch {
		return undefined;
	}
}

async function showPane(
	api: HerdrApi,
	pane: HerdrPane,
	panes: readonly HerdrPane[],
	context: HerdrPluginContext,
	beside: boolean,
): Promise<string> {
	const here = context.focused_pane_id;
	const sharesItsTab = panes.some((other) => other.tab_id === pane.tab_id && other.pane_id !== pane.pane_id);
	if (!beside || !here || !context.tab_id || (pane.tab_id === context.tab_id && !sharesItsTab)) {
		await api.request("pane.focus", { pane_id: pane.pane_id });
		return `went to the editor in ${pane.pane_id}`;
	}
	if (pane.tab_id === context.tab_id) {
		// Already beside you, it goes back to a tab of its own, and you stay where you are unless you were in it.
		await api.request("pane.move", {
			pane_id: pane.pane_id,
			destination: { type: "new_tab", workspace_id: pane.workspace_id, label: EDITOR_TAB },
			focus: here === pane.pane_id,
		});
		return `sent the editor in ${pane.pane_id} back to a tab of its own`;
	}
	await api.request("pane.move", {
		pane_id: pane.pane_id,
		destination: { type: "tab", tab_id: context.tab_id, target_pane_id: here, split: "right" },
		focus: true,
	});
	return `brought the editor in ${pane.pane_id} beside ${here}`;
}

async function openPane(
	api: HerdrApi,
	context: HerdrPluginContext,
	workspace: Workspace,
	beside: boolean,
): Promise<string> {
	const common = {
		plugin_id: HERDR_PLUGIN_ID,
		entrypoint: EDITOR_PANE_ENTRYPOINT,
		cwd: workspace.root,
		focus: true,
	};
	if (beside && context.focused_pane_id) {
		const opened = await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", {
			...common,
			placement: "split",
			target_pane_id: context.focused_pane_id,
			direction: "right",
		});
		await focusOpened(api, opened.plugin_pane.pane);
		return `opened an editor on ${workspace.root} beside ${context.focused_pane_id}`;
	}
	const opened = await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", {
		...common,
		placement: "tab",
		workspace_id: context.workspace_id,
	});
	await api.request("tab.rename", { tab_id: opened.plugin_pane.pane.tab_id, label: EDITOR_TAB });
	await focusOpened(api, opened.plugin_pane.pane);
	return `opened an editor on ${workspace.root}, in a tab of its own`;
}

/**
 * Focuses a pane the plugin opened, in every herdr client: herdr focuses it in its server, but moves its clients'
 * views only for a request to focus a pane, so without one a client goes on showing the tab it was on.
 */
export async function focusOpened(api: HerdrApi, pane: HerdrPane): Promise<void> {
	await api.request("pane.focus", { pane_id: pane.pane_id });
}

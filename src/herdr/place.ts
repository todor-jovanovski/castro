// Where in herdr a command runs, from what herdr gives every pane's processes: the herdr session, named by its socket,
// which is the same after herdr restarts, and the pane and workspace.
import { HerdrApi } from "./api.ts";

export interface HerdrPlace {
	/** The herdr server's socket, which names its session. */
	session: string;
	pane: string;
	workspace: string;
	/** Whether the pane is the herdr plugin's editor pane, which closes when its editor quits. */
	editorPane: boolean;
}

/** The plugin's id and its editor pane's entrypoint, as its manifest names them. */
export const HERDR_PLUGIN_ID = "castro";
export const EDITOR_PANE_ENTRYPOINT = "editor";

/**
 * The herdr pane this process runs in, if it runs in one. A pane keeps the ids it started with after moving to
 * another workspace, so herdr is asked where it is now, which only an unanswering herdr leaves to the ids it started
 * with.
 */
export async function herdrPlace(env: NodeJS.ProcessEnv = process.env): Promise<HerdrPlace | undefined> {
	const { HERDR_ENV, HERDR_SOCKET_PATH, HERDR_PANE_ID, HERDR_WORKSPACE_ID } = env;
	if (HERDR_ENV !== "1" || !HERDR_SOCKET_PATH || !HERDR_PANE_ID) return undefined;
	const editorPane =
		env.HERDR_PLUGIN_ID === HERDR_PLUGIN_ID && env.HERDR_PLUGIN_ENTRYPOINT_ID === EDITOR_PANE_ENTRYPOINT;
	const pane = await new HerdrApi(HERDR_SOCKET_PATH, 2000).pane(HERDR_PANE_ID).catch(() => undefined);
	const workspace = pane?.workspace_id ?? HERDR_WORKSPACE_ID;
	if (!workspace) return undefined;
	return { session: HERDR_SOCKET_PATH, pane: pane?.pane_id ?? HERDR_PANE_ID, workspace, editorPane };
}

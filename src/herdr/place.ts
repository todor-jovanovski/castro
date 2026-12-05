// Where in herdr a command runs, from what herdr gives every pane's processes: the herdr session, named by its socket,
// which is the same after herdr restarts, and the pane and workspace.
import { HerdrApi } from "./api.ts";

export interface HerdrPlace {
	/** The herdr server's socket, which names its session. */
	session: string;
	pane: string;
	workspace: string;
	/**
	 * Whether this process is the pane's own program, so the pane closes when it exits, as castro editor is in the herdr
	 * plugin's editor pane, and wherever a shell ran it with exec.
	 */
	ownsPane: boolean;
}

/** The plugin's id and its panes' entrypoints, as its manifest names them. */
export const HERDR_PLUGIN_ID = "castro";
export const EDITOR_PANE_ENTRYPOINT = "editor";
export const AGENT_PANE_ENTRYPOINT = "agent";
/** An agent on a task, which the orchestrator opens with the task's name in CASTRO_TASK. */
export const TASK_AGENT_PANE_ENTRYPOINT = "task-agent";
export const SESSIONS_PANE_ENTRYPOINT = "sessions";

/**
 * The herdr pane this process runs in, if it runs in one. A pane keeps the ids it started with after moving to
 * another workspace, so herdr is asked where it is now, which only an unanswering herdr leaves to the ids it started
 * with. Whether the process is the pane's own program is asked of herdr too, rather than read from what herdr gave
 * the plugin's editor pane, which a pane herdr restored no longer has.
 */
export async function herdrPlace(
	env: NodeJS.ProcessEnv = process.env,
	pid: number = process.pid,
): Promise<HerdrPlace | undefined> {
	const { HERDR_ENV, HERDR_SOCKET_PATH, HERDR_PANE_ID, HERDR_WORKSPACE_ID } = env;
	if (HERDR_ENV !== "1" || !HERDR_SOCKET_PATH || !HERDR_PANE_ID) return undefined;
	const api = new HerdrApi(HERDR_SOCKET_PATH, 2000);
	const pane = await api.pane(HERDR_PANE_ID).catch(() => undefined);
	const workspace = pane?.workspace_id ?? HERDR_WORKSPACE_ID;
	if (!workspace) return undefined;
	const id = pane?.pane_id ?? HERDR_PANE_ID;
	const info = await api.processInfo(id).catch(() => undefined);
	return { session: HERDR_SOCKET_PATH, pane: id, workspace, ownsPane: info?.shell_pid === pid };
}

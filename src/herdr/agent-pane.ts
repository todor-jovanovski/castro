// Switching between the editor and the agent (the spec's "Processes"): from an agent's pane to the editor, as opening
// it does, and from any other pane to the herdr workspace's agent, the one the switch last left there, or that you last
// sent a message from, if it is still open, or else the first herdr lists, Castro's agents before other agents herdr
// knows. With no agent in the herdr workspace, it opens one in a tab of its own named "agent", running castro as the
// pane's own program at the root of the workspace of the pane you are in, so quitting the agent closes the pane.
// Switching account opens the model picker of the Castro agent you are in, or else of the one the switch would go to.
import type { EditorServerRuntime } from "../editor/server.ts";
import { sendSessionCommand } from "../sessions/commands.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { CASTRO_AGENT } from "./agent-reporting.ts";
import type { HerdrApi, HerdrPane, HerdrPluginContext } from "./api.ts";
import { focusOpened, folderWorkspace, showEditor } from "./editor-pane.ts";
import { lastAgent, recordLastAgent } from "./last-agents.ts";
import { AGENT_PANE_ENTRYPOINT, HERDR_PLUGIN_ID } from "./place.ts";

/** The tab an agent pane opened on its own is named. */
export const AGENT_TAB = "agent";

export interface SwitchOptions {
	api: HerdrApi;
	context: HerdrPluginContext;
	runtime: EditorServerRuntime;
}

/** Switches between the editor and the agent, and says where it went. */
export async function switchEditorAgent({ api, context, runtime }: SwitchOptions): Promise<string> {
	const workspace = context.workspace_id;
	if (!workspace) throw new Error("herdr named no workspace to switch in");
	const panes = await api.panes(workspace);
	const here = panes.find((pane) => pane.pane_id === context.focused_pane_id);
	if (here?.agent) {
		recordLastAgent({ session: api.socket, workspace, pane: here.pane_id, at: Date.now() }, runtime.home);
		await showEditor({ api, context, runtime, beside: false });
		return `went to the editor from the agent in ${here.pane_id}`;
	}
	const last = lastAgent(api.socket, workspace, runtime.home);
	const agent = chooseAgent(
		panes.filter((pane) => pane.agent),
		last,
	);
	if (agent) {
		await api.request("pane.focus", { pane_id: agent.pane_id });
		return `went to the agent in ${agent.pane_id}, ${agent.pane_id === last ? "the herdr workspace's last" : agent.agent}`;
	}
	const folder = context.focused_pane_cwd ?? context.workspace_cwd;
	const root = folderWorkspace(folder, runtime.home)?.root ?? folder;
	if (!root) throw new Error("herdr named no folder to start the agent in");
	await openAgentPane(api, workspace, root);
	return `opened an agent in ${root}, in a tab of its own`;
}

/**
 * The agent the switch goes to among a herdr workspace's agents: the one it last left there, which sending a message
 * from an agent also makes it, if it is still open, or else the first herdr lists, Castro's agents before others.
 */
export function chooseAgent(agents: readonly HerdrPane[], last: string | undefined): HerdrPane | undefined {
	return (
		agents.find((pane) => pane.pane_id === last) ?? agents.find((pane) => pane.agent === CASTRO_AGENT) ?? agents[0]
	);
}

/**
 * Opens the model picker of the Castro agent in the pane you are in, or else of the herdr workspace's, as the switch
 * chooses it, which it focuses first; says which.
 */
export function pickModelInAgent(options: SwitchOptions): Promise<string> {
	return openInAgent(options, "pick-model", { what: "the model picker", doing: "switch account" });
}

/** Opens the review picker of the Castro agent the switch account shortcut would open its model picker in. */
export function reviewInAgent(options: SwitchOptions): Promise<string> {
	return openInAgent(options, "review", { what: "the review picker", doing: "review" });
}

/**
 * Opens a picker of the Castro agent in the pane you are in, or else of the herdr workspace's, as the switch chooses
 * it, which it focuses first; says which.
 */
async function openInAgent(
	{ api, context, runtime }: SwitchOptions,
	command: "pick-model" | "review",
	{ what, doing }: { what: string; doing: string },
): Promise<string> {
	const workspace = context.workspace_id;
	if (!workspace) throw new Error(`herdr named no workspace to ${doing} in`);
	const agents = (await api.panes(workspace)).filter((pane) => pane.agent === CASTRO_AGENT);
	const here = agents.find((pane) => pane.pane_id === context.focused_pane_id);
	const agent = here ?? chooseAgent(agents, lastAgent(api.socket, workspace, runtime.home));
	if (!agent) throw new Error(`No Castro agent runs in this workspace to ${doing} in`);
	const record = openSessions(runtime.home).find(
		(open) => open.herdr?.session === api.socket && open.herdr.pane === agent.pane_id,
	);
	if (!record) throw new Error("The agent in this workspace has no open session yet; try again");
	if (!here) await api.request("pane.focus", { pane_id: agent.pane_id });
	const answer = await sendSessionCommand(record.socket, { command });
	if (!answer.ok) throw new Error(`The agent cannot ${doing}: ${answer.error}`);
	return `opened ${what} of the agent in ${agent.pane_id}`;
}

/** Opens an agent at a folder in a tab of its own named "agent", focused, running castro as the pane's own program. */
export async function openAgentPane(api: HerdrApi, workspace: string, root: string): Promise<HerdrPane> {
	const opened = await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", {
		plugin_id: HERDR_PLUGIN_ID,
		entrypoint: AGENT_PANE_ENTRYPOINT,
		cwd: root,
		focus: true,
		placement: "tab",
		workspace_id: workspace,
	});
	await api.request("tab.rename", { tab_id: opened.plugin_pane.pane.tab_id, label: AGENT_TAB });
	await focusOpened(api, opened.plugin_pane.pane);
	return opened.plugin_pane.pane;
}

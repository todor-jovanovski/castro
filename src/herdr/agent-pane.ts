// Switching between the editor and the agent (the spec's "Processes"): from an agent's pane to the editor, as opening
// it does, and from any other pane to the herdr workspace's agent, the one the switch last left there if it is still
// open, or else the first herdr lists, Castro's agents before other agents herdr knows. With no agent in the herdr
// workspace, it opens one in a tab of its own named "agent", running castro as the pane's own program at the root of
// the workspace of the pane you are in, so quitting the agent closes the pane.
import type { EditorServerRuntime } from "../editor/server.ts";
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
	const agents = panes.filter((pane) => pane.agent);
	const last = lastAgent(api.socket, workspace, runtime.home);
	const agent =
		agents.find((pane) => pane.pane_id === last) ?? agents.find((pane) => pane.agent === CASTRO_AGENT) ?? agents[0];
	if (agent) {
		await api.request("pane.focus", { pane_id: agent.pane_id });
		return `went to the agent in ${agent.pane_id}, ${agent.pane_id === last ? "the one it last left" : agent.agent}`;
	}
	const folder = context.focused_pane_cwd ?? context.workspace_cwd;
	const root = folderWorkspace(folder, runtime.home)?.root ?? folder;
	if (!root) throw new Error("herdr named no folder to start the agent in");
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
	return `opened an agent in ${root}, in a tab of its own`;
}

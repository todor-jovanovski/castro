// Sending from the editor to the agent (the spec's "Agent and editor"): what the editor sends goes to the agent the
// switch between the editor and the agent would go to, among the herdr workspace's Castro agents connected to the
// editor server, and you go there. With no Castro agent in the herdr workspace, one opens as the switch opens it, and
// takes what was sent as it connects. Outside herdr it goes to the agent you last sent a message, and the editor says
// so. The editor server runs this in a process of its own, castro __editor send-to-agent, so it never waits on herdr.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { EditorConnection } from "../editor/rpc.ts";
import { log } from "../log.ts";
import { chooseAgent, openAgentPane } from "./agent-pane.ts";
import { CASTRO_AGENT } from "./agent-reporting.ts";
import { HerdrApi, type HerdrPane } from "./api.ts";
import { lastAgent } from "./last-agents.ts";

/** How long the editor server may take to answer, as a claim allows. */
const EDITOR_ANSWER_MS = 30_000;

/** What the editor server says to choose the agent by (nvim/lua/castro/send.lua). */
interface SendContext {
	agents: { pid: number; session?: string; pane?: string }[];
	/** The herdr workspaces that use the editor server, the most recent first. */
	uses: { session: string; workspace: string; at: number }[];
	/** The editor server's workspace, where an agent opened for it starts. */
	root: string;
}

/**
 * Delivers what the editor server holds as sent under an id, and says what the editor should tell you, if anything;
 * throws when no agent can take it.
 */
export async function sendToAgent(socket: string, id: string, home: string): Promise<string | undefined> {
	const connection = await EditorConnection.connect(socket);
	try {
		// While this runs, the editor server waits for it before it stops, so it never waits on a busy one for long.
		const lua = <T>(code: string, args: unknown[]) =>
			connection.request<T>("nvim_exec_lua", [code, args], { signal: AbortSignal.timeout(EDITOR_ANSWER_MS) });
		const context = await lua<SendContext>("return require('castro.send').context()", []);
		for (const use of context.uses) {
			// herdr session delete removes the folder holding its socket.
			if (!existsSync(dirname(use.session))) continue;
			const api = new HerdrApi(use.session);
			const panes = await api.panes(use.workspace).catch(() => undefined);
			if (!panes || panes.length === 0) continue;
			const castroAgents = panes.filter((pane) => pane.agent === CASTRO_AGENT);
			const connected = new Set(
				context.agents.flatMap((agent) => (agent.session === use.session && agent.pane ? [agent.pane] : [])),
			);
			const chosen = chooseAgent(
				castroAgents.filter((pane) => connected.has(pane.pane_id)),
				lastAgent(use.session, use.workspace, home),
			);
			if (chosen && (await lua<boolean>("return require('castro.send').deliver(...)", [id, chosen.pane_id]))) {
				await api.request("pane.focus", { pane_id: chosen.pane_id });
				log("editor", `sent from the editor to the agent in ${chosen.pane_id}`, home);
				return undefined;
			}
			if (castroAgents.length > 0) {
				throw new Error(
					"No agent in this herdr workspace is connected to this editor: an agent connects to the editor server of the checkout it runs in",
				);
			}
			const opened: HerdrPane = await openAgentPane(api, use.workspace, context.root);
			await lua("require('castro.send').hold(...)", [id, opened.pane_id]);
			log("editor", `opened an agent in ${opened.pane_id} for what the editor sent`, home);
			return undefined;
		}
		if (!(await lua<boolean>("return require('castro.send').deliver(...)", [id, null]))) {
			throw new Error(`No agent runs in ${context.root}`);
		}
		log("editor", "sent from the editor to the agent last sent a message, outside herdr", home);
		return "Sent to the agent you last sent a message, into your next message there";
	} finally {
		await connection.close();
	}
}

// The global shortcuts for runs, which the herdr plugin's actions call: going to the herdr workspace's runs tab, and
// restarting the run in the focused pane, or the workspace's last started run from any other pane.
import { join } from "node:path";
import type { HerdrApi, HerdrPluginContext } from "../herdr/api.ts";
import { RUNS_TAB } from "../herdr/run-panes.ts";
import { withLock } from "../tasks/lock.ts";
import { allLiveRecords, newRequest, REQUEST_FILE, type RunRecord, writeJson } from "./records.ts";
import { answered } from "./runs.ts";

/** Focuses the herdr workspace's runs tab, and says so. */
export async function goToRuns(api: HerdrApi, context: HerdrPluginContext): Promise<string> {
	const workspace = context.workspace_id;
	if (!workspace) throw new Error("herdr named no workspace to go to the runs of");
	const tabs = (
		await api.request<{ tabs: { tab_id: string; label?: string }[] }>("tab.list", { workspace_id: workspace })
	).tabs;
	const tab = tabs.find((each) => each.label === RUNS_TAB);
	if (!tab) throw new Error("This workspace has no runs yet; the agent starts them with its runs tool");
	await api.request("tab.focus", { tab_id: tab.tab_id });
	return `went to the runs tab ${tab.tab_id}`;
}

/**
 * Restarts the run in the focused pane, or else the herdr workspace's last started run, and says which; under the run's
 * lock until the run's wrapper took the request, so an agent's request made meanwhile never overwrites it first.
 */
export async function restartFromShortcut(api: HerdrApi, context: HerdrPluginContext, root?: string): Promise<string> {
	const runs = allLiveRecords(root).filter(
		({ place }) => place?.session === api.socket && place.workspace === context.workspace_id,
	);
	const focused = runs.find(({ record }) => record.pane === context.focused_pane_id);
	const chosen = focused ?? runs.sort((a, b) => b.record.started - a.record.started)[0];
	if (!chosen) throw new Error("No run to restart in this workspace; the agent starts runs with its runs tool");
	await withLock(chosen.dir, () => restart(chosen.dir, chosen.record));
	return `restarted ${chosen.record.name}${focused ? ", the focused pane's run" : ", the workspace's last started run"}`;
}

async function restart(dir: string, record: RunRecord): Promise<void> {
	const request = newRequest("restart", "you");
	writeJson(join(dir, REQUEST_FILE), request);
	process.kill(record.wrapper, "SIGUSR1");
	await answered(dir, request);
}

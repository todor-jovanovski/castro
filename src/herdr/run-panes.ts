// Runs in herdr: each in a pane of its herdr workspace's runs tab.
import type { RunPanes } from "../runs/panes.ts";
import type { HerdrApi, HerdrPane } from "./api.ts";
import { HERDR_PLUGIN_ID } from "./place.ts";

/** The tab a herdr workspace's runs show in. */
export const RUNS_TAB = "runs";
/** The herdr plugin's entrypoint for a run's pane. */
export const RUN_PANE_ENTRYPOINT = "run";

interface HerdrTab {
	tab_id: string;
	label?: string;
}

interface LayoutPane {
	pane_id: string;
	rect?: { width: number; height: number };
	area?: { width: number; height: number };
}

export function herdrRunPanes(api: HerdrApi, workspace: string): RunPanes {
	return {
		isOpen: async (pane) => (await api.pane(pane)) !== undefined,
		start: (run) => openRunPane(api, workspace, run),
	};
}

/**
 * Opens a run's pane, unfocused, in its herdr workspace's runs tab, making the tab with the first run; each further
 * pane splits the largest pane there, across its longer side, so the panes make a grid.
 */
async function openRunPane(
	api: HerdrApi,
	workspace: string,
	run: { name: string; cwd: string; env: Record<string, string> },
): Promise<void> {
	const common = {
		plugin_id: HERDR_PLUGIN_ID,
		entrypoint: RUN_PANE_ENTRYPOINT,
		cwd: run.cwd,
		env: run.env,
		focus: false,
	};
	const tabs = (await api.request<{ tabs: HerdrTab[] }>("tab.list", { workspace_id: workspace })).tabs;
	const tab = tabs.find((each) => each.label === RUNS_TAB);
	const panes = tab ? (await api.panes(workspace)).filter((pane) => pane.tab_id === tab.tab_id) : [];
	let opened: HerdrPane;
	if (!tab || panes.length === 0) {
		opened = (
			await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", { ...common, placement: "tab" })
		).plugin_pane.pane;
		await api.request("tab.rename", { tab_id: opened.tab_id, label: RUNS_TAB });
	} else {
		const { target, direction } = await splitTarget(api, panes);
		// herdr refuses a split that names a workspace as well as the pane it splits.
		opened = (
			await api.request<{ plugin_pane: { pane: HerdrPane } }>("plugin.pane.open", {
				...common,
				placement: "split",
				target_pane_id: target,
				direction,
			})
		).plugin_pane.pane;
	}
	await api.request("pane.rename", { pane_id: opened.pane_id, label: run.name }).catch(() => undefined);
}

/** The pane a new run's pane splits, the largest in the runs tab, and across which side, its longer one on screen. */
async function splitTarget(
	api: HerdrApi,
	panes: readonly HerdrPane[],
): Promise<{ target: string; direction: "right" | "down" }> {
	const first = panes[0] as HerdrPane;
	try {
		const layout = (await api.request<{ layout: { panes: LayoutPane[] } }>("pane.layout", { pane_id: first.pane_id }))
			.layout;
		const sized = layout.panes
			.map((pane) => ({ id: pane.pane_id, size: pane.rect ?? pane.area }))
			.filter((pane): pane is { id: string; size: { width: number; height: number } } => !!pane.size)
			.sort((a, b) => b.size.width * b.size.height - a.size.width * a.size.height);
		const largest = sized[0];
		if (largest && largest.size.width > 0 && largest.size.height > 0) {
			// A terminal's cells are about twice as tall as they are wide.
			return { target: largest.id, direction: largest.size.width >= 2 * largest.size.height ? "right" : "down" };
		}
	} catch {}
	const last = panes[panes.length - 1] as HerdrPane;
	return { target: last.pane_id, direction: panes.length % 2 === 1 ? "right" : "down" };
}

// The orchestrator end to end (docs/phase-1-plan.md, milestone 9), in a throwaway herdr session with Castro installed:
// its global shortcut's action opens it in a popup over the pane you are in, listing every open session, and Enter
// goes to one in another workspace and closes the popup.
import { describe, expect } from "vitest";
import type { TestHerdr } from "../support/herdr.ts";
import { castroTest as test } from "./fixtures.ts";
import { invoke, newWorkspace, panes, waitFor } from "./herdr-session.ts";

async function agentPane(herdr: TestHerdr, workspace: string) {
	return waitFor(`Castro's agent in ${workspace}`, async () =>
		(await panes(herdr, workspace)).find((pane) => pane.agent === "castro"),
	);
}

async function focusedWorkspace(herdr: TestHerdr): Promise<string | undefined> {
	const { workspaces } = await herdr.cli<{ workspaces: { workspace_id: string; focused?: boolean }[] }>(
		"workspace",
		"list",
	);
	return workspaces.find((workspace) => workspace.focused)?.workspace_id;
}

describe("the orchestrator", () => {
	test("opens in a popup, lists the open sessions, and goes to one in another workspace", async ({ herdr }) => {
		const api = await newWorkspace(herdr, "api");
		await invoke(herdr, "switch-editor-agent");
		const agent = await agentPane(herdr, api.workspace);
		const web = await newWorkspace(herdr, "web");
		expect(await focusedWorkspace(herdr)).toBe(web.workspace);

		const client = herdr.attachClient({ cols: 140, rows: 40 });
		try {
			await invoke(herdr, "sessions");
			await client.waitForScreen("castro sessions", 30_000);
			await client.waitForScreen(/api\s+\S*api/);
			await client.waitForScreen("1 open");

			client.write("\r");
			await waitFor("The agent's workspace focused", async () =>
				(await focusedWorkspace(herdr)) === api.workspace ? true : undefined,
			);
			await waitFor("The agent's pane focused", async () =>
				(await panes(herdr, api.workspace)).find((pane) => pane.focused)?.pane_id === agent.pane_id ? true : undefined,
			);
			await waitFor("The popup closed", async () => (client.screen().includes("castro sessions") ? undefined : true));
		} finally {
			client.dispose();
		}
	});
});

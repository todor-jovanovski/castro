// Switching account end to end (docs/phase-3-plan.md step 2), in a throwaway herdr session with Castro installed: the
// global shortcut's action, from any pane, opens the model picker of the agent the switch would go to, and takes you
// there.
import { describe } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import type { TestHerdr } from "../support/herdr.ts";
import { castroTest as test } from "./fixtures.ts";
import { editorPane, invoke, newWorkspace, panes, waitFor } from "./herdr-session.ts";

async function agentPane(herdr: TestHerdr, workspace: string) {
	return waitFor(`Castro's agent in ${workspace}`, async () =>
		(await panes(herdr, workspace)).find((pane) => pane.agent === "castro"),
	);
}

/** Waits until a pane's screen shows some text. */
async function shows(herdr: TestHerdr, pane: string, text: string): Promise<void> {
	await waitFor(`${text} in ${pane}`, async () => {
		const screen = await herdr.cliText("pane", "read", pane, "--source", "recent-unwrapped", "--lines", "60");
		return screen.includes(text) ? true : undefined;
	});
}

describe("switching account", () => {
	test("opens the model picker of the workspace's agent from another pane, and goes to it", async ({ herdr }) => {
		const { workspace } = await newWorkspace(herdr, "project");
		await invoke(herdr, "switch-editor-agent");
		const agent = await agentPane(herdr, workspace);
		await waitFor("The agent's open session", async () =>
			openSessions(herdr.home).some((record) => record.herdr?.pane === agent.pane_id) ? true : undefined,
		);
		// From the editor, which the switch goes to from the agent.
		await invoke(herdr, "switch-editor-agent");
		const editor = await editorPane(herdr, workspace);
		await waitFor("The editor focused", async () =>
			(await panes(herdr, workspace)).find((pane) => pane.focused)?.pane_id === editor.pane_id ? true : undefined,
		);

		await invoke(herdr, "switch-account");
		await shows(herdr, agent.pane_id, "Models of the accounts the default list names");
		await waitFor("The agent focused", async () =>
			(await panes(herdr, workspace)).find((pane) => pane.focused)?.pane_id === agent.pane_id ? true : undefined,
		);
	});
});

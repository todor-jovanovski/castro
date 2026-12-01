// Sending from the editor to the agent end to end (the spec's "Agent and editor"), in a throwaway herdr session with
// Castro installed: what the editor sends goes into the next message of the agent the switch would go to, which you go
// to, or of an agent opened for it when the herdr workspace has none.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { TestHerdr } from "../support/herdr.ts";
import { castroTest as test } from "./fixtures.ts";
import { editorPane, inEditor, invoke, newWorkspace, panes, waitFor } from "./herdr-session.ts";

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

/** Opens a file in the editor, selects its first two lines and sends them, as Ctrl+Option+K does. */
async function sendLines(socket: string, file: string): Promise<void> {
	await inEditor(
		socket,
		`vim.cmd.edit(${JSON.stringify(file)})
		vim.api.nvim_win_set_cursor(0, { 1, 0 })
		vim.cmd("normal! Vj")
		require("castro.actions").run("send-to-agent")`,
	);
}

describe("sending from the editor", () => {
	test("goes into the next message of the agent the switch goes to, and takes you there", async ({ herdr }) => {
		const { workspace, folder } = await newWorkspace(herdr, "project");
		writeFileSync(join(folder, "app.ts"), "const first = 1;\nconst second = 2;\nconst third = 3;\n");
		await invoke(herdr, "switch-editor-agent");
		const agent = await agentPane(herdr, workspace);
		await invoke(herdr, "switch-editor-agent");
		const editor = await editorPane(herdr, workspace);
		await waitFor("The agent connected to the editor server", async () =>
			(await inEditor<number>(editor.socket, "return #require('castro.agents').list()")) > 0 ? true : undefined,
		);

		await sendLines(editor.socket, join(folder, "app.ts"));
		await shows(herdr, agent.pane_id, "app.ts:1-2");
		await shows(herdr, agent.pane_id, "const second = 2;");
		await waitFor("The agent focused", async () =>
			(await panes(herdr, workspace)).find((pane) => pane.focused)?.pane_id === agent.pane_id ? true : undefined,
		);
	});

	test("opens an agent where the herdr workspace has none, which takes what was sent", async ({ herdr }) => {
		const { workspace, folder } = await newWorkspace(herdr, "lonely");
		writeFileSync(join(folder, "app.ts"), "const first = 1;\nconst second = 2;\n");
		await invoke(herdr, "open-editor");
		const editor = await editorPane(herdr, workspace);

		await sendLines(editor.socket, join(folder, "app.ts"));
		const agent = await agentPane(herdr, workspace);
		await shows(herdr, agent.pane_id, "app.ts:1-2");
		expect((await panes(herdr, workspace)).find((pane) => pane.focused)?.pane_id).toBe(agent.pane_id);
	});
});

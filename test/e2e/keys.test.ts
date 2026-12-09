// The global shortcuts end to end (the spec's "Keybindings" and "Processes"): the herdr plugin's actions they call,
// Castro's section in herdr's configuration, and the keys themselves sent to a herdr client as a terminal sends them,
// with the Kitty keyboard protocol or without, through herdr to its bindings and to the editor in a pane.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { lastAgentsDir } from "../../src/herdr/last-agents.ts";
import type { TestHerdr } from "../support/herdr.ts";
import { castroTest as test } from "./fixtures.ts";
import { editorPane, inEditor, invoke, newWorkspace, panes, tabs, waitFor } from "./herdr-session.ts";

/** A key as a terminal with the Kitty keyboard protocol reports it: its code, and its modifiers as one number. */
function kitty(code: number, { shift = false, alt = false, ctrl = false, cmd = false } = {}): string {
	const modifiers = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0) + (cmd ? 8 : 0);
	return `\x1b[${code};${modifiers}u`;
}

/** The picker open in an editor server, with what it lists, once it lists something. */
async function picker(socket: string): Promise<{ source: string; items: string[] }> {
	return waitFor("A picker listing something", async () => {
		const open = await inEditor<{ source: string; items: string[] }>(
			socket,
			`local picker = require("snacks").picker.get()[1]
			if not picker then return { source = "", items = {} } end
			return { source = picker.opts.source or "", items = vim.tbl_map(function(item) return item.file or item.text or "" end, picker:items()) }`,
		);
		return open.items.length > 0 ? open : undefined;
	});
}

/** The pane of a workspace that runs Castro's agent, once it has reported to herdr. */
async function agentPane(herdr: TestHerdr, workspace: string) {
	return waitFor(`Castro's agent in ${workspace}`, async () =>
		(await panes(herdr, workspace)).find((pane) => pane.agent === "castro"),
	);
}

describe("the global shortcuts' actions", () => {
	test("switch between the editor and the agent, opening an agent where there is none", async ({ herdr }) => {
		const { workspace, pane } = await newWorkspace(herdr, "project");
		await invoke(herdr, "switch-editor-agent");
		const agent = await agentPane(herdr, workspace);
		expect(await tabs(herdr, workspace)).toContainEqual(
			expect.objectContaining({ tab_id: agent.tab_id, label: "agent", focused: true }),
		);

		// From the agent to the editor, which remembers the agent it left.
		await invoke(herdr, "switch-editor-agent");
		const editor = await editorPane(herdr, workspace);
		expect(editor.focused).toBe(true);
		expect(readdirSync(lastAgentsDir(herdr.home))).toHaveLength(1);

		// Back to that agent, though herdr lists another agent first.
		await herdr.cli("pane", "report-agent", "--source", "test", "--agent", "claude", "--state", "idle", pane);
		await waitFor("The other agent", async () =>
			(await panes(herdr, workspace)).some((p) => p.agent === "claude") ? true : undefined,
		);
		await invoke(herdr, "switch-editor-agent");
		expect((await panes(herdr, workspace)).find((p) => p.focused)?.pane_id).toBe(agent.pane_id);

		// Without a record, Castro's agent comes before the others.
		await invoke(herdr, "switch-editor-agent");
		await waitFor("The editor", async () => ((await editorPane(herdr, workspace)).focused ? true : undefined));
		rmSync(lastAgentsDir(herdr.home), { recursive: true });
		await invoke(herdr, "switch-editor-agent");
		expect((await panes(herdr, workspace)).find((p) => p.focused)?.pane_id).toBe(agent.pane_id);
	});

	test("open their searches' pickers in the workspace's editor, from any pane", async ({ herdr }) => {
		const { workspace, folder } = await newWorkspace(herdr, "project");
		writeFileSync(join(folder, "found.ts"), "export const needle = 1;\n");
		await invoke(herdr, "go-to-file");
		const editor = await editorPane(herdr, workspace);
		expect(editor.focused).toBe(true);
		expect(await picker(editor.socket)).toEqual({ source: "files", items: expect.arrayContaining(["found.ts"]) });

		// From the editor's own pane too, in place of the picker you are in.
		await invoke(herdr, "find-in-files");
		await waitFor("The grep picker alone", async () => {
			const sources = await inEditor<string[]>(
				editor.socket,
				"return vim.tbl_map(function(picker) return picker.opts.source end, require('snacks').picker.get())",
			);
			return sources.join() === "grep" ? true : undefined;
		});
		expect((await editorPane(herdr, workspace)).pane_id).toBe(editor.pane_id);
	});
});

describe("Castro's keys through herdr", () => {
	test("reach herdr's bindings and the editor as WezTerm sends them, once castro keys adds Castro's section", async ({
		herdr,
	}) => {
		mkdirSync(join(herdr.home, ".castro"), { recursive: true });
		writeFileSync(
			join(herdr.home, ".castro", "keymap.toml"),
			'[editor]\ncomment = ["ctrl+alt+/", "ctrl+alt+shift+7", "ctrl+alt+y"]\n',
		);
		const keys = execFileSync(join(herdr.home, ".local", "bin", "castro"), ["keys", "--yes"], {
			env: herdr.env,
			encoding: "utf8",
		});
		expect(keys).toContain("herdr: wrote Castro's section");
		expect(keys).toMatch(/reloaded 1 running herdr server/);

		const client = herdr.attachClient();
		try {
			const { workspace, folder } = await newWorkspace(herdr, "project");
			writeFileSync(join(folder, "found.lua"), "local a = 1\nlocal b = 2\nlocal c = 3\nlocal d = 4\nlocal e = 5\n");
			await client.waitForScreen("project");

			// Ctrl+Option+A, a herdr binding of Castro's, opens the agent where there is none.
			client.write(kitty(97, { ctrl: true, alt: true }));
			await agentPane(herdr, workspace);
			const log = () => readFileSync(join(herdr.home, ".castro", "logs", "castro.log"), "utf8");
			await waitFor("The switch's log line", async () =>
				/herdr: switch-editor-agent from \S+, by keybinding: opened an agent in /.test(log()) ? true : undefined,
			);

			// Ctrl+Option+Shift+O opens the file picker in the editor, where the file is opened.
			client.write(kitty(111, { ctrl: true, alt: true, shift: true }));
			const editor = await editorPane(herdr, workspace);
			expect(await picker(editor.socket)).toMatchObject({ source: "files" });
			await client.waitForScreen("found.lua", 60_000);
			client.write("found.lua\r");
			await waitFor("The file to open", async () =>
				(await inEditor<string>(editor.socket, "return vim.fn.expand('%:t')")) === "found.lua" ? true : undefined,
			);

			// Editor shortcuts reach Neovim through herdr: with a symbol, with shift on a digit, and with a letter from a
			// terminal without the Kitty keyboard protocol, which sends Esc and the control character.
			const firstLine = () => inEditor<string>(editor.socket, "return vim.api.nvim_buf_get_lines(0, 0, 1, false)[1]");
			client.write(kitty(47, { ctrl: true, alt: true }));
			await waitFor("The line to be commented", async () =>
				(await firstLine()) === "-- local a = 1" ? true : undefined,
			);
			client.write(kitty(55, { ctrl: true, alt: true, shift: true }));
			await waitFor("The line to be uncommented", async () =>
				(await firstLine()) === "local a = 1" ? true : undefined,
			);
			client.write("\x1b\x19");
			await waitFor("The line to be commented again", async () =>
				(await firstLine()) === "-- local a = 1" ? true : undefined,
			);
			// With an arrow, which terminals send in xterm's way with or without the protocol: Ctrl+Option+Left goes back.
			const line = () => inEditor<number>(editor.socket, "return vim.fn.line('.')");
			await inEditor(editor.socket, "vim.cmd('normal! 3G') vim.cmd('normal! 5G')");
			client.write("\x1b[1;7D");
			await waitFor("The jump back", async () => ((await line()) === 3 ? true : undefined));
			client.write("\x1b[1;7C");
			await waitFor("The jump forward", async () => ((await line()) === 5 ? true : undefined));
			// And with a digit: Ctrl+Option+1 opens the file explorer.
			client.write(kitty(49, { ctrl: true, alt: true }));
			await waitFor("The file explorer", async () =>
				(await inEditor<number>(editor.socket, "return #require('snacks').picker.get({ source = 'explorer' })")) > 0
					? true
					: undefined,
			);
			// And Ctrl+Option+0, a herdr binding with a digit, opens the review picker of the workspace's agent.
			client.write(kitty(48, { ctrl: true, alt: true }));
			await waitFor("The review shortcut's log line", async () =>
				/herdr: review from \S+, by keybinding: opened the review picker of the agent in /.test(log())
					? true
					: undefined,
			);
			expect(log()).toMatch(/herdr: go-to-file from \S+, by keybinding: opened its picker in the editor/);
			expect(log()).toMatch(/editor: mapped \d+ keys of the keymap's editor section/);
		} finally {
			client.dispose();
		}
	});
});

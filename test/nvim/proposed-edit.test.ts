// A proposed edit in the editor (docs/phase-3-plan.md step 6) against a real editor server with diffview: your file on
// the left and the edit on the right, which you change there, written to its file for the agent to read; no language
// server starts for the edit's buffer, and closing it once answered takes its view and buffer away. Answering it in the
// editor is the agent's connection's to test (test/nvim/agent.test.ts).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { test as base } from "./fixtures.ts";

const test = base.extend<{ screen: EditorConnection; folder: string }>({
	/** An editor attached to the editor server, as castro editor attaches one, whose notifications are kept. */
	screen: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await connection.request("nvim_ui_attach", [160, 40, { ext_linegrid: true }]);
		await connection.request("nvim_exec_lua", [
			"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
			[],
		]);
		await use(connection);
		await connection.close();
	},
	/** A folder outside git, as a proposed edit needs none, with the agent's folder for the edit's file beside it. */
	folder: async ({ editorServer }, use) => {
		const folder = join(editorServer.home, "project");
		mkdirSync(folder);
		mkdirSync(join(editorServer.home, "edits", "1"), { recursive: true });
		await use(folder);
	},
});

const lua = <T>(editor: EditorConnection, code: string, ...args: unknown[]) =>
	editor.request<T>("nvim_exec_lua", [code, args]);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until ask answers something, which nil from Lua, null here, is not. */
async function waitFor<T>(what: string, ask: () => Promise<T | null | undefined>, ms = 10_000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const answer = await ask();
		if (answer !== undefined && answer !== null) return answer;
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await pause(100);
	}
}

/** The edit's view once both its sides are loaded: the files they show, and the windows they are in. */
const opened = (editor: EditorConnection) =>
	waitFor("The edit's view", () =>
		lua<{ left: string; right: string; leftWindow: number; rightWindow: number } | null>(
			editor,
			`local view = require("diffview.lib").get_current_view()
			if not view or not view.cur_layout or not view.cur_layout:is_files_loaded() then return nil end
			local layout = view.cur_layout
			return {
				left = vim.api.nvim_buf_get_name(layout.a.file.bufnr),
				right = vim.api.nvim_buf_get_name(layout.b.file.bufnr),
				leftWindow = layout.a.id,
				rightWindow = layout.b.id,
			}`,
		),
	);

/** A language server inside Neovim for plain text, which attaches to every text file it is enabled for. */
const FAKE_SERVER = `vim.lsp.config("castro_fake", {
	filetypes = { "text" },
	root_markers = { "notes.txt" },
	cmd = function(dispatchers)
		local closing = false
		return {
			request = function(method, _, callback)
				if method == "initialize" then callback(nil, { capabilities = {} }) else callback(nil, nil) end
				return true, 1
			end,
			notify = function() return true end,
			is_closing = function() return closing end,
			terminate = function() closing = true end,
		}
	end,
})
vim.lsp.enable("castro_fake")`;

describe("a proposed edit in the editor", () => {
	test("shows your file beside the edit, which you change on the right and the agent reads from its file", async ({
		editorServer,
		screen,
		folder,
	}) => {
		await lua(screen, FAKE_SERVER);
		const notes = join(folder, "notes.txt");
		writeFileSync(notes, "one\ntwo\nthree\n");
		const file = join(editorServer.home, "edits", "1", "notes.txt");
		writeFileSync(file, "one\nTWO\nthree\n");
		const spec = { path: notes, file, left: notes, shown: "notes.txt" };

		await lua(screen, "require('castro.proposed_edit').open(...)", spec);
		const view = await opened(screen);
		expect({ left: view.left, right: view.right }).toEqual({ left: notes, right: file });
		expect(await lua(screen, "return _G.said")).toContain(
			"The agent proposes this edit to notes.txt: change it on the right, then accept it (:CastroAccept) or reject it (:CastroReject) here, or answer it in the agent",
		);
		const right = await lua<number>(screen, "return require('castro.proposed_edit').current().buffer");
		expect(await lua(screen, "return vim.bo[...].buftype", right)).toBe("acwrite");
		// Your file has its language server, and the edit's buffer none.
		await waitFor("The language server on your file", () =>
			lua<boolean | null>(screen, `return #vim.lsp.get_clients({ bufnr = vim.fn.bufnr(...) }) > 0 or nil`, notes),
		);
		expect(await lua(screen, "return #vim.lsp.get_clients({ bufnr = ... })", right)).toBe(0);

		// What you type on the right is written to the edit's file.
		await lua(screen, "vim.api.nvim_set_current_win(...) vim.api.nvim_win_set_cursor(0, { 3, 0 })", view.rightWindow);
		await screen.request("nvim_input", ["ccTHREE<Esc>"]);
		await waitFor("The change written", async () =>
			readFileSync(file, "utf8") === "one\nTWO\nTHREE\n" ? true : undefined,
		);
		// And take writes what the buffer holds, as a change made without typing.
		const written = statSync(file).ino;
		await lua(screen, "vim.api.nvim_buf_set_lines(..., 0, 1, true, { 'ONE' })", right);
		expect(await lua(screen, "return require('castro.proposed_edit').take(...)", file)).toBe(true);
		expect(readFileSync(file, "utf8")).toBe("ONE\nTWO\nTHREE\n");
		// Written whole beside the file and renamed over it, never over it in place, so the agent never reads it half
		// written, and nothing is left beside it, once the write the change itself makes, as Neovim tells of it a moment
		// later, is done too.
		expect(statSync(file).ino).not.toBe(written);
		await waitFor("Nothing left beside the edit's file", async () =>
			existsSync(`${file}.writing`) ? undefined : true,
		);
		expect(readFileSync(notes, "utf8")).toBe("one\ntwo\nthree\n");

		// Closing its tab keeps what you changed, which opening it again shows.
		await lua(screen, "vim.cmd('tabclose')");
		await lua(screen, "require('castro.proposed_edit').open(...)", spec);
		await opened(screen);
		expect(await lua(screen, "return vim.api.nvim_buf_get_lines(..., 0, -1, true)", right)).toEqual([
			"ONE",
			"TWO",
			"THREE",
		]);

		// Once answered, its view closes and its buffer goes.
		const tabs = await lua<number>(screen, "return #vim.api.nvim_list_tabpages()");
		await lua(screen, "require('castro.proposed_edit').close(...)", file);
		expect(await lua(screen, "return #vim.api.nvim_list_tabpages()")).toBe(tabs - 1);
		expect(await lua(screen, "return vim.api.nvim_buf_is_valid(...)", right)).toBe(false);
		expect(await lua(screen, "return require('castro.proposed_edit').take(...)", file)).toBe(true);
	});

	test("keeps a file's line endings and encoding, and shows a new file against an empty one", async ({
		editorServer,
		screen,
		folder,
	}) => {
		const crlf = join(editorServer.home, "edits", "1", "windows.txt");
		const bytes = Buffer.from("first\r\nsécond\r\nlast", "latin1");
		writeFileSync(crlf, bytes);
		const windows = join(folder, "windows.txt");
		writeFileSync(windows, "first\r\nlast");
		await lua(screen, "require('castro.proposed_edit').open(...)", {
			path: windows,
			file: crlf,
			left: windows,
			shown: "windows.txt",
		});
		await opened(screen);
		expect(await lua(screen, "return require('castro.proposed_edit').take(...)", crlf)).toBe(true);
		expect(readFileSync(crlf).equals(bytes)).toBe(true);
		await lua(screen, "require('castro.proposed_edit').close(...)", crlf);

		const empty = join(editorServer.home, "edits", "1", "empty");
		mkdirSync(empty);
		const left = join(empty, "new.txt");
		writeFileSync(left, "");
		const file = join(editorServer.home, "edits", "1", "new.txt");
		writeFileSync(file, "brand new\n");
		await lua(screen, "require('castro.proposed_edit').open(...)", {
			path: join(folder, "new.txt"),
			file,
			left,
			shown: "new.txt",
		});
		const view = await opened(screen);
		expect(view.left).toBe(left);
		expect(await lua(screen, "return vim.bo[vim.fn.bufnr(...)].modifiable", left)).toBe(false);
		// Once answered, the empty file's buffer goes with the edit's.
		await lua(screen, "require('castro.proposed_edit').close(...)", file);
		expect(await lua(screen, "return vim.fn.bufnr(...)", left)).toBe(-1);
	});
});

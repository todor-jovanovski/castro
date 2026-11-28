// Opening a file or folder in the editor server, as castro editor <file> and a link click do (the spec's "Processes").
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { openInEditorServer } from "../../src/editor/open.ts";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { test } from "./fixtures.ts";

interface Place {
	file: string;
	line: number;
	column: number;
	mode: string;
	/** How far the cursor's screen line is from the window's middle. */
	offCentre: number;
	windows: number;
}

const place = (editor: EditorConnection) =>
	editor.request<Place>("nvim_exec_lua", [
		`local cursor = vim.api.nvim_win_get_cursor(0)
		return {
			file = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(0), ':t'),
			line = cursor[1],
			column = cursor[2] + 1,
			mode = vim.api.nvim_get_mode().mode,
			offCentre = math.abs(vim.fn.winline() - vim.api.nvim_win_get_height(0) / 2),
			windows = #vim.api.nvim_tabpage_list_wins(0),
		}`,
		[],
	]);

/** The places Ctrl+O goes back to, newest first, as far as it goes. */
const jumpsBack = (editor: EditorConnection, count: number) =>
	editor.request<string[]>("nvim_exec_lua", [
		`local places = {}
		for _ = 1, ... do
			vim.cmd('execute "normal! \\\\<C-o>"')
			table.insert(places, vim.fn.fnamemodify(vim.api.nvim_buf_get_name(0), ':t') .. ':' .. vim.fn.line('.'))
		end
		return places`,
		[count],
	]);

function writeLines(path: string, count: number): void {
	writeFileSync(path, Array.from({ length: count }, (_, index) => `line ${index + 1} ünïcode`).join("\n"));
}

describe("opening in the editor", () => {
	test("puts the cursor on the line and column, centred, with each jump on the jumplist", async ({
		editorServer,
		editor,
	}) => {
		const [first, second] = [join(editorServer.home, "first.txt"), join(editorServer.home, "second.txt")];
		writeLines(first, 200);
		writeLines(second, 200);
		await openInEditorServer(editorServer.socketPath, { path: first, line: 100, column: 9 }, "text");
		expect(await place(editor)).toMatchObject({ file: "first.txt", line: 100, column: 9, mode: "n" });
		expect((await place(editor)).offCentre).toBeLessThanOrEqual(1);
		await openInEditorServer(editorServer.socketPath, { path: first, line: 150 }, "text");
		// Without a column, the first character that is not a space.
		expect(await place(editor)).toMatchObject({ file: "first.txt", line: 150, column: 1 });
		await openInEditorServer(editorServer.socketPath, { path: second, line: 20 }, "text");
		expect(await place(editor)).toMatchObject({ file: "second.txt", line: 20 });
		expect(await jumpsBack(editor, 2)).toEqual(["first.txt:150", "first.txt:100"]);
	});

	test("counts columns in characters, and keeps the line and column within the file", async ({
		editorServer,
		editor,
	}) => {
		const file = join(editorServer.home, "short.txt");
		writeLines(file, 3);
		// "line 1 ünïcode": the 10th character, ï, starts at byte 10, after ü's two bytes.
		await openInEditorServer(editorServer.socketPath, { path: file, line: 1, column: 10 }, "text");
		expect(await editor.request("nvim_win_get_cursor", [0])).toEqual([1, 10]);
		await openInEditorServer(editorServer.socketPath, { path: file, line: 99, column: 99 }, "text");
		expect(await place(editor)).toMatchObject({ line: 3 });
	});

	test("leaves insert, visual and command-line mode first", async ({ editorServer, editor }) => {
		const file = join(editorServer.home, "modes.txt");
		writeLines(file, 30);
		for (const keys of ["itext", "vj", ":echo", "d"]) {
			await editor.request("nvim_input", ["<C-\\><C-n>"]);
			await editor.request("nvim_input", [keys]);
			await openInEditorServer(editorServer.socketPath, { path: file, line: 20 }, "text");
			expect(await place(editor), keys).toMatchObject({ file: "modes.txt", line: 20, mode: "n" });
		}
		expect(await editor.request("nvim_buf_get_lines", [0, 0, 1, false])).toEqual(["line 1 ünïcode"]);
	});

	test("goes to a window of the tab that shows the file, or uses one to edit in", async ({ editorServer, editor }) => {
		const [shown, other] = [join(editorServer.home, "shown.txt"), join(editorServer.home, "other.txt")];
		writeLines(shown, 10);
		writeLines(other, 10);
		await editor.request("nvim_command", [`edit ${shown}`]);
		await editor.request("nvim_command", [`vsplit ${other}`]);
		await openInEditorServer(editorServer.socketPath, { path: shown, line: 5 }, "text");
		expect(await place(editor)).toMatchObject({ file: "shown.txt", line: 5, windows: 2 });

		// Never in a terminal's window.
		await editor.request("nvim_command", ["only"]);
		await editor.request("nvim_command", ["vsplit | terminal"]);
		await openInEditorServer(editorServer.socketPath, { path: other, line: 3 }, "text");
		expect(await place(editor)).toMatchObject({ file: "other.txt", line: 3, windows: 2 });
		expect(
			await editor.request("nvim_exec_lua", [
				"return #vim.tbl_filter(function(w) return vim.bo[vim.api.nvim_win_get_buf(w)].buftype == 'terminal' end, vim.api.nvim_tabpage_list_wins(0))",
				[],
			]),
		).toBe(1);
	});

	test("shows a folder in the file explorer", async ({ editorServer, editor }) => {
		const folder = join(editorServer.home, "src", "deep");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "inside.ts"), "");
		await openInEditorServer(editorServer.socketPath, { path: folder }, "folder");
		const explorer = async () =>
			editor.request<{ open: boolean; listed: string[] }>("nvim_exec_lua", [
				`local picker = require('snacks').picker.get({ source = 'explorer' })[1]
				if not picker then return { open = false, listed = {} } end
				return { open = true, listed = vim.tbl_map(function(item) return vim.fn.fnamemodify(item.file, ':t') end, picker:items()) }`,
				[],
			]);
		const deadline = Date.now() + 5000;
		while (!(await explorer()).listed.includes("inside.ts") && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		expect(await explorer()).toMatchObject({ open: true, listed: expect.arrayContaining(["deep", "inside.ts"]) });
	});
});

// Files that change on disk while open (castro.disk_watch): noticed as they change, a buffer without changes is read
// again with every cursor and view kept on their text, and one holding your changes keeps them and says so at once.
import { readFileSync, renameSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { test as base } from "./fixtures.ts";

const test = base.extend<{ screen: EditorConnection }>({
	/** An editor attached to the editor server, as castro editor attaches one, whose notifications are kept. */
	screen: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await connection.request("nvim_ui_attach", [100, 30, { ext_linegrid: true }]);
		await connection.request("nvim_exec_lua", [
			"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
			[],
		]);
		await use(connection);
		await connection.close();
	},
});

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");

const lua = <T>(editor: EditorConnection, code: string, ...args: unknown[]) =>
	editor.request<T>("nvim_exec_lua", [code, args]);

const firstLine = (editor: EditorConnection) => lua<string>(editor, "return vim.fn.getline(1)");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what: string, condition: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await pause(50);
	}
}

describe("files changed on disk while open", () => {
	test("are read again as they change, keeping your cursor and view on their text", async ({
		editorServer,
		screen,
	}) => {
		const file = join(editorServer.home, "changed.txt");
		writeFileSync(file, numbered(40));
		await lua(screen, "vim.cmd.edit(...) vim.api.nvim_win_set_cursor(0, { 30, 0 }) vim.cmd('normal! zt')", file);
		const view = "return { vim.fn.getline(vim.fn.line('w0')), vim.fn.getline('.'), vim.bo.modified }";
		const before = await lua<[string, string, boolean]>(screen, view);
		expect(before[1]).toBe("line 30");

		// As a git checkout or a formatter changes it, with nothing asking Neovim to look.
		writeFileSync(file, `new top\n${numbered(40)}`);
		await waitFor("The file to be read again", async () => (await firstLine(screen)) === "new top");
		expect(await lua(screen, view)).toEqual(before);
		expect(await lua(screen, "return vim.fn.line('.')")).toBe(31);
	});

	test("are noticed when replaced, or deleted and written again, and after", async ({ editorServer, screen }) => {
		const file = join(editorServer.home, "replaced.txt");
		writeFileSync(file, "first\n");
		await lua(screen, "vim.cmd.edit(...)", file);

		// As a save that writes a new file and renames it over the old one.
		writeFileSync(`${file}.new`, "renamed over\n");
		renameSync(`${file}.new`, file);
		await waitFor("The replaced file to be read", async () => (await firstLine(screen)) === "renamed over");

		// As git checkout writes a file.
		unlinkSync(file);
		writeFileSync(file, "written again\n");
		await waitFor("The file written again to be read", async () => (await firstLine(screen)) === "written again");

		writeFileSync(file, "changed in place\n");
		await waitFor("The file changed in place to be read", async () => (await firstLine(screen)) === "changed in place");
	});

	test("keep your unsaved changes, and say at once that the file changed", async ({ editorServer, screen }) => {
		const file = join(editorServer.home, "yours.txt");
		writeFileSync(file, "base\n");
		await lua(screen, "require('castro.autosave').delay_ms = 600000");
		await lua(screen, "vim.cmd.edit(...) vim.api.nvim_buf_set_lines(0, 0, -1, true, { 'yours' })", file);

		writeFileSync(file, "theirs\n");
		await waitFor(
			"The change on disk to be told",
			async () => (await lua<string[]>(screen, "return _G.said")).length > 0,
		);
		expect(await lua(screen, "return _G.said")).toEqual([
			"yours.txt changed on disk since you opened or last saved it, so your changes are not saved over it on their own: :w! saves yours over it, :e! loads the one on disk",
		]);
		expect(await lua(screen, "return { vim.fn.getline(1), vim.bo.modified }")).toEqual(["yours", true]);
		expect(readFileSync(file, "utf8")).toBe("theirs\n");
	});

	test("take a file written again with the same text, and save over it without asking", async ({
		editorServer,
		screen,
	}) => {
		const file = join(editorServer.home, "same.txt");
		writeFileSync(file, "same\n");
		await lua(screen, "vim.cmd.edit(...)", file);

		const later = new Date(Date.now() + 5000);
		utimesSync(file, later, later);
		await waitFor("The newer file to be taken", async () => {
			return !(await lua<boolean>(screen, "return require('castro.disk').changed(vim.api.nvim_get_current_buf())"));
		});

		// Neovim would ask whether to write over a file that changed since it read it, holding every request.
		await lua(screen, "vim.api.nvim_buf_set_lines(0, 0, -1, true, { 'mine' })");
		await waitFor("The change to be saved", () => readFileSync(file, "utf8") === "mine\n");
		expect(await lua(screen, "return _G.said")).toEqual([]);
	});
});

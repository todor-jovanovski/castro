// Autosave (the spec's "Neovim configuration"): every change to a file is saved on its own about a second after the
// last change to it, in any mode, and at once when you leave its buffer, the editor loses focus or it detaches; never
// over a file that changed on disk, nor a file Neovim cannot write or a buffer with no file.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { EditorConnection } from "../../src/editor/rpc.ts";
import { test } from "./fixtures.ts";

const read = (path: string) => readFileSync(path, "utf8");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what: string, condition: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await pause(50);
	}
}

const modified = (editor: EditorConnection, buffer = 0) =>
	editor.request<boolean>("nvim_exec_lua", ["return vim.bo[...].modified", [buffer]]);

/** An editor attached as you would attach one, whose notifications are kept to read back. */
async function attach(socket: string): Promise<{ ui: EditorConnection; said: () => Promise<string[]> }> {
	const ui = await EditorConnection.connect(socket);
	await ui.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
	await ui.request("nvim_exec_lua", [
		"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
		[],
	]);
	return { ui, said: () => ui.request<string[]>("nvim_exec_lua", ["return _G.said", []]) };
}

describe("autosave", () => {
	test("saves a changed file a second after the last change, in insert mode too, without leaving it", async ({
		editorServer,
		editor,
	}) => {
		const notes = join(editorServer.home, "notes.txt");
		writeFileSync(notes, "draft\n");
		await editor.request("nvim_command", [`edit ${notes}`]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["first"]]);
		await pause(400);
		expect(read(notes)).toBe("draft\n");
		await waitFor("The change to be saved", () => read(notes) === "first\n");
		expect(await modified(editor)).toBe(false);
		// A change to how the file is written changes no line, and is saved all the same.
		await editor.request("nvim_command", ["setlocal fileformat=dos"]);
		await waitFor("The new line endings to be saved", () => read(notes) === "first\r\n");
		await editor.request("nvim_command", ["setlocal fileformat=unix"]);
		await waitFor("The line endings to be saved again", () => read(notes) === "first\n");

		// Typing keeps putting it off; a pause saves it, and you stay where you were.
		for (const keys of ["Go", "typed", " on", " and on"]) {
			await editor.request("nvim_input", [keys]);
			await pause(400);
			expect(read(notes)).toBe("first\n");
		}
		await waitFor("What was typed to be saved", () => read(notes) === "first\ntyped on and on\n");
		expect(await editor.request("nvim_get_mode")).toMatchObject({ mode: "i" });
		await editor.request("nvim_input", [" more<Esc>"]);
		await waitFor("The rest to be saved", () => read(notes) === "first\ntyped on and on more\n");
		// What one insert typed is undone at once, saved or not.
		await editor.request("nvim_input", ["u"]);
		await waitFor("The undo to be saved", () => read(notes) === "first\n");
	});

	test("saves the changes made in a buffer you are not looking at, as a rename across files makes", async ({
		editorServer,
		editor,
	}) => {
		const other = join(editorServer.home, "other.txt");
		writeFileSync(other, "before\n");
		await editor.request("nvim_exec_lua", [
			"local buffer = vim.fn.bufadd(...) vim.fn.bufload(buffer) vim.api.nvim_buf_set_lines(buffer, 0, -1, false, { 'renamed' })",
			[other],
		]);
		await waitFor("The hidden buffer's change to be saved", () => read(other) === "renamed\n");
	});

	test("saves at once when you leave the buffer, the editor loses focus or it detaches", async ({
		editorServer,
		editor,
	}) => {
		const [first, second] = [join(editorServer.home, "first.txt"), join(editorServer.home, "second.txt")];
		writeFileSync(first, "1\n");
		writeFileSync(second, "2\n");
		const { ui } = await attach(editorServer.socketPath);
		// Saves a minute after a change, so only the saves made at once can save within the test.
		await editor.request("nvim_exec_lua", ["require('castro.autosave').delay_ms = 60000", []]);
		await editor.request("nvim_command", [`edit ${first}`]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["left"]]);
		await editor.request("nvim_command", [`edit ${second}`]);
		await waitFor("The buffer left to be saved", () => read(first) === "left\n");

		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["unfocused"]]);
		await ui.request("nvim_ui_set_focus", [false]);
		await waitFor("The change to be saved as the editor lost focus", () => read(second) === "unfocused\n");

		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["detached"]]);
		await ui.close();
		await waitFor("The change to be saved as the editor detached", () => read(second) === "detached\n");
	});

	test("saves at once when an editor detaches unsaid, as Neovim does not say while another autocommand waits", async ({
		editorServer,
		editor,
	}) => {
		const file = join(editorServer.home, "file.txt");
		writeFileSync(file, "1\n");
		const { ui } = await attach(editorServer.socketPath);
		await editor.request("nvim_exec_lua", ["require('castro.autosave').delay_ms = 60000", []]);
		await editor.request("nvim_command", [`edit ${file}`]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["detached"]]);
		await editor.request("nvim_set_option_value", ["eventignore", "UILeave", {}]);
		await ui.close();
		await waitFor("The change to be saved as the editor detached", () => read(file) === "detached\n");
	});

	test("never saves over a file that changed on disk, nor one it may not write or a buffer with no file", async ({
		editorServer,
		editor,
	}) => {
		const { ui, said } = await attach(editorServer.socketPath);
		const theirs = join(editorServer.home, "theirs.txt");
		writeFileSync(theirs, "base\n");
		await editor.request("nvim_command", [`edit ${theirs}`]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine"]]);
		// Written by another program while yours were unsaved.
		writeFileSync(theirs, "theirs, written meanwhile\n");
		await pause(1500);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine, then more"]]);
		await pause(1500);
		expect(read(theirs)).toBe("theirs, written meanwhile\n");
		expect(await modified(editor)).toBe(true);

		const locked = join(editorServer.home, "locked.txt");
		writeFileSync(locked, "base\n");
		await editor.request("nvim_command", [`hide edit ${locked}`]);
		chmodSync(locked, 0o444);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine"]]);
		await editor.request("nvim_command", ["hide enew"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["no file"]]);
		await pause(1500);
		expect(read(locked)).toBe("base\n");
		expect(await modified(editor)).toBe(true);

		// Each said once, however often it was tried.
		expect(await said()).toEqual([
			"theirs.txt changed on disk since you opened or last saved it, so your changes are not saved over it on their own: :w! saves yours over it, :e! loads the one on disk",
			expect.stringMatching(/^Could not save locked\.txt, so it stays unsaved: E505: /),
		]);
		// Settled as it says, it is saved on its own again.
		await editor.request("nvim_command", [`buffer ${theirs}`]);
		await editor.request("nvim_command", ["write!"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine, saved"]]);
		await waitFor("The settled file to be saved", () => read(theirs) === "mine, saved\n");
		await ui.close();
	});
});

// The agent's edit, write and read tools against a real editor server (ADR-0006): a loaded file is edited through its
// loaded copy, which keeps your unsaved changes, your cursor and your view, and saves it, as one undo step; a copy
// holding unsaved changes over a file that changed on disk is never edited; and an editor server that does not answer
// within 5 seconds leaves the edit to the disk, and drops the request it takes late.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { describe, expect } from "vitest";
import { EditorLink } from "../../src/agent/editor-link.ts";
import { fileTools } from "../../src/agent/file-tools.ts";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import type { EditorServerRuntime } from "../../src/editor/server.ts";
import { test as base } from "./fixtures.ts";

type Tools = ReturnType<typeof fileTools>;

const test = base.extend<{ tools: Tools; screen: EditorConnection }>({
	tools: async ({ editorServer }, use) => {
		editorServer.recordAsWorkspaceEditorServer();
		// Not started, as in print mode: each call finds the running editor server and connects to it.
		const link = new EditorLink({
			workspace: editorServer.workspace,
			home: editorServer.home,
			herdrUse: async () => undefined,
			runtime: () => ({ home: editorServer.home }) as EditorServerRuntime,
			onState: () => undefined,
			onSend: () => undefined,
			onEditAnswer: () => {},
		});
		await use(fileTools(editorServer.home, { link: () => link, autoResizeImages: () => true }));
		await link.stop();
	},
	/** An editor attached to the editor server, as castro editor attaches one. */
	screen: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await connection.request("nvim_ui_attach", [100, 30, { ext_linegrid: true }]);
		await use(connection);
		await connection.close();
	},
});

const read = (path: string) => readFileSync(path, "utf8");

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("");
}

function edit(tools: Tools, cwd: string, path: string, edits: { oldText: string; newText: string }[]) {
	return tools.edit.execute("edit", { path, edits }, undefined, undefined, { cwd } as ExtensionToolContext);
}

function write(tools: Tools, cwd: string, path: string, content: string) {
	return tools.write.execute("write", { path, content }, undefined, undefined, { cwd } as ExtensionToolContext);
}

async function readTool(tools: Tools, cwd: string, path: string): Promise<string> {
	return textOf(await tools.read.execute("read", { path }, undefined, undefined, { cwd } as ExtensionToolContext));
}

const lua = <T>(editor: EditorConnection, code: string, ...args: unknown[]) =>
	editor.request<T>("nvim_exec_lua", [code, args]);

/** The text of the line at the top of the window, the cursor's line, and whether the buffer holds unsaved changes. */
const view = (editor: EditorConnection) =>
	lua<[string, string, boolean]>(
		editor,
		"return { vim.fn.getline(vim.fn.line('w0')), vim.fn.getline('.'), vim.bo.modified }",
	);

/** Keeps autosave from saving your changes while a test looks at them unsaved. */
const holdAutosave = (editor: EditorConnection) => lua(editor, "require('castro.autosave').delay_ms = 600000");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what: string, condition: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await pause(50);
	}
}

describe("the agent's file tools", () => {
	test("edit a loaded file through its copy, which saves it as one undo step, keeping your cursor and view", async ({
		editorServer,
		tools,
		screen,
	}) => {
		const file = join(editorServer.home, "long.txt");
		writeFileSync(file, numbered(100));
		await lua(screen, "vim.cmd.edit(...) vim.api.nvim_win_set_cursor(0, { 60, 0 }) vim.cmd('normal! zt')", file);
		const before = await view(screen);
		expect(before[1]).toBe("line 60");

		const result = await edit(tools, editorServer.home, "long.txt", [
			{ oldText: "line 10\n", newText: "line 10\nadded 1\nadded 2\n" },
			{ oldText: "line 80\n", newText: "LINE 80\n" },
		]);
		expect(textOf(result)).toBe("Successfully replaced 2 block(s) in long.txt.");
		expect(result.details?.diff).toContain("+ 11 added 1");
		expect(read(file)).toBe(
			numbered(100).replace("line 10\n", "line 10\nadded 1\nadded 2\n").replace("line 80", "LINE 80"),
		);
		// Lines added above them move the cursor and the view with their text.
		expect(await view(screen)).toEqual(before);

		await lua(screen, "vim.cmd('silent undo')");
		expect(await lua(screen, "return { vim.fn.getline(11), vim.fn.getline(80) }")).toEqual(["line 11", "line 80"]);
		await waitFor("The undo to be saved", () => read(file) === numbered(100));
	});

	test("keep your unsaved changes, which read reads", async ({ editorServer, tools, screen }) => {
		const file = join(editorServer.home, "notes.txt");
		writeFileSync(file, "first\nsecond\nthird\n");
		await holdAutosave(screen);
		await lua(screen, "vim.cmd.edit(...) vim.api.nvim_buf_set_lines(0, 0, 1, true, { 'yours' })", file);

		expect(await readTool(tools, editorServer.home, file)).toBe("yours\nsecond\nthird\n");
		await edit(tools, editorServer.home, file, [{ oldText: "third", newText: "agent's" }]);
		expect(read(file)).toBe("yours\nsecond\nagent's\n");
		expect(await lua(screen, "return vim.bo.modified")).toBe(false);

		// A copy without changes is the file on disk, which read reads.
		expect(await readTool(tools, editorServer.home, file)).toBe("yours\nsecond\nagent's\n");
	});

	test("read a copy without changes again when its file changed on disk, keeping your cursor on its text", async ({
		editorServer,
		tools,
		screen,
	}) => {
		const file = join(editorServer.home, "changed.txt");
		writeFileSync(file, numbered(40));
		await lua(screen, "vim.cmd.edit(...) vim.api.nvim_win_set_cursor(0, { 30, 0 })", file);
		// As a git checkout or a formatter changes it, before Neovim notices.
		writeFileSync(file, `new top\n${numbered(40)}`);

		await edit(tools, editorServer.home, file, [{ oldText: "line 5\n", newText: "line five\n" }]);
		expect(read(file)).toBe(`new top\n${numbered(40).replace("line 5\n", "line five\n")}`);
		const [, cursor, modified] = await view(screen);
		expect([cursor, modified]).toEqual(["line 30", false]);
		expect(await lua(screen, "return vim.fn.line('.')")).toBe(31);
	});

	test("never edit a copy holding unsaved changes while its file changed on disk", async ({
		editorServer,
		tools,
		screen,
	}) => {
		const file = join(editorServer.home, "conflict.txt");
		writeFileSync(file, "one\ntwo\n");
		await holdAutosave(screen);
		await lua(screen, "vim.cmd.edit(...) vim.api.nvim_buf_set_lines(0, 0, 1, true, { 'yours' })", file);
		writeFileSync(file, "one\ntwo\nthree\n");

		await expect(edit(tools, editorServer.home, file, [{ oldText: "two", newText: "2" }])).rejects.toThrow(
			"conflict.txt holds unsaved changes in the editor, and the file changed on disk since, so it was not changed",
		);
		await expect(write(tools, editorServer.home, file, "replaced\n")).rejects.toThrow("holds unsaved changes");
		expect(read(file)).toBe("one\ntwo\nthree\n");
		expect(await lua(screen, "return { vim.bo.modified, vim.fn.getline(1) }")).toEqual([true, "yours"]);
	});

	test("keep what you type and the agent's edit apart as undo steps", async ({ editorServer, tools, screen }) => {
		const file = join(editorServer.home, "typing.txt");
		writeFileSync(file, "start\nmiddle\nend\n");
		await lua(screen, "vim.cmd.edit(...)", file);
		await screen.request("nvim_input", ["Atyped"]);
		await waitFor("insert mode", async () => (await screen.request<{ mode: string }>("nvim_get_mode")).mode === "i");

		await edit(tools, editorServer.home, file, [{ oldText: "end", newText: "agent's end" }]);
		await screen.request("nvim_input", [" more<Esc>"]);
		await waitFor("normal mode", async () => (await screen.request<{ mode: string }>("nvim_get_mode")).mode === "n");
		const lines = () => lua<string[]>(screen, "return vim.api.nvim_buf_get_lines(0, 0, -1, true)");
		expect(await lines()).toEqual(["starttyped more", "middle", "agent's end"]);

		// What you typed after the edit, the edit, then what you typed before it.
		for (const after of [
			["starttyped", "middle", "agent's end"],
			["starttyped", "middle", "end"],
			["start", "middle", "end"],
		]) {
			await screen.request("nvim_input", ["u"]);
			await waitFor(`undoing to ${after.join(" ")}`, async () => (await lines()).join("\n") === after.join("\n"));
		}
	});

	test("edit and write the files the editor server has not loaded on disk, without loading them", async ({
		editorServer,
		tools,
		screen,
	}) => {
		const file = join(editorServer.home, "closed.txt");
		writeFileSync(file, "closed\n");
		await edit(tools, editorServer.home, file, [{ oldText: "closed", newText: "edited" }]);
		expect(read(file)).toBe("edited\n");
		const created = join(editorServer.home, "new", "file.txt");
		await write(tools, editorServer.home, created, "created\n");
		expect(read(created)).toBe("created\n");
		expect(await lua(screen, "return { require('castro.files').buffer(...) }", file), "no buffer for the file").toEqual(
			[],
		);
	});

	test("write a loaded file through its copy", async ({ editorServer, tools, screen }) => {
		const file = join(editorServer.home, "loaded.txt");
		writeFileSync(file, "old\ntext\n");
		// Loaded without a window, as the agent's editor tools or :q in a split leave one.
		await lua(screen, "vim.fn.bufload(vim.fn.bufadd(...))", file);
		await write(tools, editorServer.home, file, "new\ntext\nhere\n");
		expect(read(file)).toBe("new\ntext\nhere\n");
		expect(
			await lua(
				screen,
				"local buffer = require('castro.files').buffer(...) return { vim.api.nvim_buf_get_lines(buffer, 0, -1, true), vim.bo[buffer].modified }",
				file,
			),
		).toEqual([["new", "text", "here"], false]);
	});

	test("keep a loaded file's line endings and byte order mark", async ({ editorServer, tools, screen }) => {
		const dos = join(editorServer.home, "dos.txt");
		writeFileSync(dos, "one\r\ntwo\r\n");
		const bom = join(editorServer.home, "bom.txt");
		writeFileSync(bom, "\uFEFFone\ntwo\n");
		await lua(screen, "local dos, bom = ... vim.cmd.edit(dos) vim.cmd.split(bom)", dos, bom);
		expect(await lua(screen, "return vim.bo[vim.fn.bufnr(...)].fileformat", dos)).toBe("dos");

		await edit(tools, editorServer.home, dos, [{ oldText: "two", newText: "2\nthree" }]);
		expect(read(dos)).toBe("one\r\n2\r\nthree\r\n");
		await edit(tools, editorServer.home, bom, [{ oldText: "two", newText: "2" }]);
		expect(read(bom)).toBe("\uFEFFone\n2\n");
	});

	test("keep the bytes of a loaded line that is not UTF-8", async ({ editorServer, tools, screen }) => {
		const file = join(editorServer.home, "bytes.txt");
		writeFileSync(file, Buffer.from("good\nbad \xff byte\n", "latin1"));
		await lua(screen, "vim.cmd('edit ++enc=utf-8 ++bad=keep ' .. vim.fn.fnameescape(...))", file);

		await edit(tools, editorServer.home, file, [{ oldText: "good", newText: "fine" }]);
		expect(readFileSync(file)).toEqual(Buffer.from("fine\nbad \xff byte\n", "latin1"));
		expect(await lua(screen, "return vim.bo.modified")).toBe(false);
	});

	test("go on on disk when the editor server does not answer within 5 seconds, which drops the late request", async ({
		editorServer,
		tools,
		screen,
	}) => {
		const file = join(editorServer.home, "stuck.txt");
		writeFileSync(file, "before\n");
		await lua(screen, "vim.cmd.edit(...)", file);
		screen.notify("nvim_exec_lua", ["vim.uv.sleep(8000)", []]);

		const started = Date.now();
		await write(tools, editorServer.home, file, "agent's\n");
		expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
		expect(read(file)).toBe("agent's\n");
		// Changed again before the editor server answers, which a late write through the loaded copy would undo.
		writeFileSync(file, "later\n");
		await lua(screen, "return true");
		await pause(500);
		expect(read(file)).toBe("later\n");

		// The copy, without changes, reads the file again for the next edit.
		await edit(tools, editorServer.home, file, [{ oldText: "later", newText: "edited" }]);
		expect(read(file)).toBe("edited\n");
		expect(await lua(screen, "return { vim.fn.getline(1), vim.bo.modified }")).toEqual(["edited", false]);
	});
});

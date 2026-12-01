// The keymap's editor section in Castro's Neovim (nvim/lua/castro/keymap.lua, actions.lua): the keys castro keys
// writes, mapped in every mode, the actions they run from whatever mode they are pressed in, and the keys Castro's own
// Neovim lists for castro keys to check shortcuts against.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { runEditorAction } from "../../src/editor/open.ts";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { NO_CHANGES, parseKeymapFile } from "../../src/keymap/keymap-file.ts";
import { keyId } from "../../src/keymap/keys.ts";
import { editorKeyFile, neovimTakenKeys } from "../../src/keymap/neovim.ts";
import { keysPaths } from "../../src/keymap/places.ts";
import { type Keymap, NO_LAYERS, resolveKeymap } from "../../src/keymap/resolve.ts";
import { TestEditorServer } from "../support/editor-server.ts";
import { castroNeovim } from "./fixtures.ts";

const starter = resolveKeymap(NO_CHANGES, NO_LAYERS);

function writeKeyFile(home: string, keymap: Keymap): void {
	const file = keysPaths(home).editor;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, editorKeyFile(keymap));
}

const test = base.extend<{ editorServer: TestEditorServer; editor: EditorConnection }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	editorServer: async ({}, use) => {
		const server = await TestEditorServer.start({
			...castroNeovim,
			prepareHome: (home) => writeKeyFile(home, starter),
		});
		await use(server);
		await server.stop();
	},
	editor: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await use(connection);
		await connection.close();
	},
});

const lua = <T>(editor: EditorConnection, code: string, ...args: unknown[]) =>
	editor.request<T>("nvim_exec_lua", [code, args]);

/** Waits for a condition the editor server reaches once the keys sent to it are processed. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 5000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (done(value) || Date.now() > deadline) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const cursor = (editor: EditorConnection) =>
	lua<{ line: number; column: number; mode: string }>(
		editor,
		"local c = vim.api.nvim_win_get_cursor(0) return { line = c[1], column = c[2] + 1, mode = vim.api.nvim_get_mode().mode }",
	);

/** Opens a scratch file of numbered lines in the current window. */
async function openLines(editor: EditorConnection, home: string, name: string, count: number): Promise<string> {
	const file = join(home, name);
	writeFileSync(file, `${Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n")}\n`);
	await editor.request("nvim_command", [`edit ${file}`]);
	return file;
}

describe("the keys Castro's Neovim uses", () => {
	test("are listed for castro keys, and the starter keymap takes none of them but those it takes on purpose", async () => {
		const home = mkdtempSync(join(tmpdir(), "castro-list-keys-"));
		try {
			const taken = await neovimTakenKeys(castroNeovim, { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir() });
			// It keeps no state where editor servers keep theirs.
			expect(existsSync(join(home, ".castro"))).toBe(false);
			const ids = new Set(taken.map((taken) => keyId(taken.key)));
			// Vim's own, Neovim's default mappings, and the plugins' own where they apply.
			for (const key of ["ctrl+r", "ctrl+w", "ctrl+o", "ctrl+i", "ctrl+tab", "ctrl+s", "alt+d", "ctrl+space"]) {
				expect(ids, key).toContain(key);
			}
			// The starter keymap's Ctrl+Option chords, and Cmd chords, are free in Neovim and Castro's plugins.
			expect([...ids].filter((id) => id.startsWith("ctrl+alt+") || id.startsWith("cmd+"))).toEqual([]);

			const layers = { ...NO_LAYERS, neovim: taken };
			const keymap = resolveKeymap(NO_CHANGES, layers);
			expect(keymap.actions.flatMap((action) => action.leftOut)).toEqual([]);
			const withoutOverVim = resolveKeymap(parseKeymapFile('[editor]\nswitcher = "ctrl+tab"\n', "keymap.toml"), layers);
			expect(withoutOverVim.refusals[0]?.takenBy).toContainEqual({
				layer: "neovim",
				by: expect.stringMatching(/CTRL-<Tab> in normal mode/),
			});
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe("the editor section", () => {
	test("is mapped in every mode, with each action's description for which-key", async ({ editor }) => {
		const descriptions = await lua<Record<string, string>>(
			editor,
			`local found = {}
			for _, mode in ipairs({ "n", "x", "s", "o", "i", "c", "t" }) do
				for _, key in ipairs({ "<M-C-B>", "<M-CR>", "<C-Tab>", "<M-C-S-A>", "<M-C-Left>", "<M-C-I>", "<M-Tab>" }) do
					found[mode .. " " .. key] = vim.fn.maparg(key, mode, false, true).desc or ""
				end
			end
			return found`,
		);
		for (const mode of ["n", "x", "s", "o", "i", "c", "t"]) {
			expect(descriptions[`${mode} <M-C-B>`]).toBe("Go to declaration");
			expect(descriptions[`${mode} <M-CR>`]).toBe("Context actions and quick fixes");
			expect(descriptions[`${mode} <C-Tab>`]).toBe("Switcher: open files");
			expect(descriptions[`${mode} <M-C-S-A>`]).toBe("Find action");
			expect(descriptions[`${mode} <M-C-Left>`]).toBe("Back");
			expect(descriptions[`${mode} <M-C-I>`]).toBe("Error description");
			// Neovim would map Ctrl+Option+I by the control character it makes too, which is Option+Tab.
			expect(descriptions[`${mode} <M-Tab>`]).toBe("");
		}
	});

	test("takes no key it does not bind, and keeps the mappings, yours or another's, of a key a Ctrl chord makes", async ({
		editorServer,
		editor,
	}) => {
		// As a plugin would map Option+Esc, which Neovim reads Ctrl+Option+[ as too.
		await lua(editor, `vim.keymap.set("n", "<M-Esc>", "<Nop>", { desc = "Another's" })`);
		writeKeyFile(
			editorServer.home,
			resolveKeymap(
				parseKeymapFile('[editor]\ngo-to-declaration = "alt+tab"\nback = "ctrl+alt+["\n', "keymap.toml"),
				NO_LAYERS,
			),
		);
		const mapped = async () => {
			await lua(editor, "return require('castro.keymap').load()");
			return lua<Record<string, string>>(
				editor,
				`local desc = function(key, mode) return vim.fn.maparg(key, mode, false, true).desc or "" end
				return {
					altTab = desc("<M-Tab>", "i"),
					errorDescription = desc("<M-C-I>", "i"),
					back = desc("<M-C-[>", "i"),
					altEsc = desc("<M-Esc>", "i"),
					anothersAltEsc = desc("<M-Esc>", "n"),
				}`,
			);
		};
		const expected = {
			altTab: "Go to declaration",
			errorDescription: "Error description",
			back: "Back",
			altEsc: "",
			anothersAltEsc: "Another's",
		};
		expect(await mapped()).toEqual(expected);
		// Again, as castro keys reloads it, unmapping what the first load mapped.
		expect(await mapped()).toEqual(expected);
	});

	test("is mapped again when castro keys reloads it, without the keys it no longer has", async ({
		editorServer,
		editor,
	}) => {
		writeKeyFile(
			editorServer.home,
			resolveKeymap(
				parseKeymapFile('[editor]\ngo-to-declaration = "ctrl+alt+y"\nback = []\n', "keymap.toml"),
				NO_LAYERS,
			),
		);
		expect(await lua(editor, "return require('castro.keymap').load()")).toBeGreaterThan(10);
		const mapped = await lua<Record<string, string>>(
			editor,
			`return { b = vim.fn.maparg("<M-C-B>", "i"), y = vim.fn.maparg("<M-C-Y>", "i", false, true).desc or "", back = vim.fn.maparg("<M-C-Left>", "n") }`,
		);
		expect(mapped).toEqual({ b: "", y: "Go to declaration", back: "" });
	});
});

describe("the editor's actions", () => {
	test("go back and forth through the jumplist, from insert mode too", async ({ editorServer, editor }) => {
		await openLines(editor, editorServer.home, "jumps.txt", 40);
		await editor.request("nvim_command", ["normal! 10G"]);
		await editor.request("nvim_command", ["normal! 30G"]);
		await editor.request("nvim_input", ["<M-C-Left>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 10,
			),
		).toMatchObject({ line: 10, mode: "n" });
		await editor.request("nvim_input", ["<M-C-Right>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 30,
			),
		).toMatchObject({ line: 30 });
		await editor.request("nvim_input", ["A<M-C-Left>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 10 && at.mode === "n",
			),
		).toMatchObject({
			line: 10,
			mode: "n",
		});
	});

	test("go to the next error, or the next warning in a file without errors", async ({ editorServer, editor }) => {
		await openLines(editor, editorServer.home, "problems.txt", 20);
		const diagnose = (severities: [number, string][]) =>
			lua(
				editor,
				`local ns = vim.api.nvim_create_namespace("castro.test")
				vim.diagnostic.set(ns, 0, vim.tbl_map(function(d)
					return { lnum = d[1] - 1, col = 0, message = "problem", severity = vim.diagnostic.severity[d[2]] }
				end, ...))`,
				severities,
			);
		await diagnose([
			[5, "WARN"],
			[12, "ERROR"],
			[15, "WARN"],
		]);
		await editor.request("nvim_command", ["normal! 1G"]);
		await editor.request("nvim_input", ["<M-C-J>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 12,
			),
		).toMatchObject({ line: 12 });
		await diagnose([
			[5, "WARN"],
			[15, "WARN"],
		]);
		await editor.request("nvim_input", ["<C-\\><C-n>:1<CR><M-C-J>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 5,
			),
		).toMatchObject({ line: 5 });
		await editor.request("nvim_input", ["<C-\\><C-n><M-C-S-J>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 15,
			),
		).toMatchObject({ line: 15 });
	});

	test("comment a line, the selection, or the line you type in, staying in insert mode, or in Select mode", async ({
		editorServer,
		editor,
	}) => {
		const file = join(editorServer.home, "comment.lua");
		writeFileSync(file, "local a = 1\nlocal b = 2\nlocal c = 3\n");
		await editor.request("nvim_command", [`edit ${file}`]);
		const lines = () => editor.request<string[]>("nvim_buf_get_lines", [0, 0, -1, false]);
		await editor.request("nvim_input", ["<M-C-/>"]);
		expect(await until(lines, (now) => now[0] === "-- local a = 1")).toEqual([
			"-- local a = 1",
			"local b = 2",
			"local c = 3",
		]);
		await editor.request("nvim_input", ["jVj<M-C-/>"]);
		expect(await until(lines, (now) => now[2] === "-- local c = 3")).toEqual([
			"-- local a = 1",
			"-- local b = 2",
			"-- local c = 3",
		]);
		await editor.request("nvim_input", ["<Esc>ggA<M-C-/>"]);
		expect(await until(lines, (now) => now[0] === "local a = 1")).toEqual([
			"local a = 1",
			"-- local b = 2",
			"-- local c = 3",
		]);
		expect((await cursor(editor)).mode).toBe("i");
		// Select mode, as a snippet's placeholder is in, where keys type over the selection.
		await editor.request("nvim_input", ["<Esc>gg0wgh<M-C-/>"]);
		expect(await until(lines, (now) => now[0] === "-- local a = 1")).toEqual([
			"-- local a = 1",
			"-- local b = 2",
			"-- local c = 3",
		]);
	});

	test("reformat the file, or only the lines of a selection, whichever Visual or Select mode holds it", async ({
		editorServer,
		editor,
	}) => {
		// A formatter that changes every line it can, so a range shows by what it leaves alone.
		await lua(
			editor,
			`local conform = require("conform")
			conform.formatters.castro_upper = { command = "tr", args = { "a-z", "A-Z" } }
			conform.formatters_by_ft.text = { "castro_upper" }`,
		);
		const file = join(editorServer.home, "reformat.txt");
		writeFileSync(file, "one\nTWO\nthree\nFOUR\nfive\nSIX\nseven\n");
		await editor.request("nvim_command", [`edit ${file}`]);
		const lines = () => editor.request<string[]>("nvim_buf_get_lines", [0, 0, -1, false]);
		await editor.request("nvim_input", ["3G0<C-v>l<M-C-L>"]);
		expect(await until(lines, (now) => now[2] === "THREE")).toEqual([
			"one",
			"TWO",
			"THREE",
			"FOUR",
			"five",
			"SIX",
			"seven",
		]);
		await editor.request("nvim_input", ["<Esc>5G0gh<M-C-L>"]);
		expect(await until(lines, (now) => now[4] === "FIVE")).toEqual([
			"one",
			"TWO",
			"THREE",
			"FOUR",
			"FIVE",
			"SIX",
			"seven",
		]);
		await editor.request("nvim_input", ["<Esc><M-C-L>"]);
		expect(await until(lines, (now) => now[0] === "ONE")).toEqual([
			"ONE",
			"TWO",
			"THREE",
			"FOUR",
			"FIVE",
			"SIX",
			"SEVEN",
		]);
	});

	test("go to a line and column you type, leaving command-line mode first", async ({ editorServer, editor }) => {
		await openLines(editor, editorServer.home, "lines.txt", 40);
		await editor.request("nvim_input", [":echo<M-C-G>"]);
		await until(
			() => lua<string>(editor, "return vim.bo.filetype"),
			(filetype) => filetype === "snacks_input",
		);
		await editor.request("nvim_input", ["<C-u>25:4<CR>"]);
		expect(
			await until(
				() => cursor(editor),
				(at) => at.line === 25,
			),
		).toMatchObject({ line: 25, column: 4, mode: "n" });
	});

	test("close the file and keep its window, and list Castro's actions with their keys", async ({
		editorServer,
		editor,
	}) => {
		const first = await openLines(editor, editorServer.home, "first.txt", 3);
		await editor.request("nvim_command", ["vsplit"]);
		await openLines(editor, editorServer.home, "second.txt", 3);
		await editor.request("nvim_input", ["<M-C-W>"]);
		const state = () =>
			lua<{ windows: number; name: string }>(
				editor,
				"return { windows = #vim.api.nvim_tabpage_list_wins(0), name = vim.api.nvim_buf_get_name(0) }",
			);
		expect(await until(state, (now) => now.name === first)).toEqual({ windows: 2, name: first });

		await editor.request("nvim_input", ["<M-C-S-A>"]);
		const items = () =>
			lua<string[]>(
				editor,
				`local picker = require("snacks").picker.get()[1]
				if not picker then return {} end
				return vim.tbl_map(function(item) return item.label .. " " .. item.keys end, picker:items())`,
			);
		expect(await until(items, (listed) => listed.length > 0)).toEqual(
			expect.arrayContaining(["Go to declaration ctrl+alt+b", "Find action ctrl+alt+shift+a", ":CastroStop "]),
		);
	});
});

describe("the global shortcuts' searches", () => {
	/** The items of the picker open in the editor server, once it lists some. */
	const pickerItems = (editor: EditorConnection) =>
		until(
			() =>
				lua<{ source: string; items: string[] }>(
					editor,
					`local picker = require("snacks").picker.get()[1]
					if not picker then return { source = "", items = {} } end
					return { source = picker.opts.source or "", items = vim.tbl_map(function(item) return item.file or item.text or "" end, picker:items()) }`,
				),
			(open) => open.items.length > 0,
			// The first search installs Castro's fd and ripgrep, as on a clean Mac.
			60_000,
		);

	test("open their pickers in the editor server, with Castro's own fd and ripgrep", async ({
		editorServer,
		editor,
	}) => {
		mkdirSync(join(editorServer.home, "src"));
		writeFileSync(join(editorServer.home, "src", "found.ts"), "export const needle = 1;\n");
		await runEditorAction(editorServer.socketPath, "go-to-file");
		expect(await pickerItems(editor)).toEqual({ source: "files", items: expect.arrayContaining(["src/found.ts"]) });
		const path = await lua<string>(editor, "return vim.env.PATH");
		expect(path.split(":").slice(0, 2).sort()).toEqual([
			expect.stringMatching(/\/fd@[^/]+$/),
			expect.stringMatching(/\/ripgrep@[^/]+$/),
		]);

		await editor.request("nvim_input", ["<Esc><Esc>"]);
		await until(
			() => lua<number>(editor, "return #require('snacks').picker.get()"),
			(open) => open === 0,
		);
		await runEditorAction(editorServer.socketPath, "find-in-files");
		await until(
			() => lua<string>(editor, "return vim.bo.filetype"),
			(filetype) => filetype === "snacks_picker_input",
		);
		await editor.request("nvim_input", ["needle"]);
		expect((await pickerItems(editor)).items).toEqual(expect.arrayContaining([expect.stringMatching(/found\.ts$/)]));
	});

	test("refuses an action the editor server's version does not have", async ({ editorServer }) => {
		await expect(runEditorAction(editorServer.socketPath, "no-such-action")).rejects.toThrow(
			/runs a version of Castro without the action no-such-action/,
		);
	});
});

// So the Neovim this level's tests run is the one castro runs.
inject("neovimProgram");

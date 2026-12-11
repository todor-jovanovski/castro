import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { neovimEnvironment, neovimInit } from "../../src/editor/neovim-environment.ts";
import { TestEditorServer } from "../support/editor-server.ts";
import { castroNeovim, test } from "./fixtures.ts";

const within = <T>(promise: Promise<T>, ms: number) =>
	Promise.race([
		promise,
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)),
	]);

/** The plugins nvim/lua/castro/plugins.lua lists, by folder name. */
const PLUGINS = [
	"nvim-lspconfig",
	"roslyn.nvim",
	"mason.nvim",
	"blink.cmp",
	"nvim-treesitter",
	"snacks.nvim",
	"gitsigns.nvim",
	"conform.nvim",
	"which-key.nvim",
	"rose-pine",
];

describe("Castro's Neovim configuration", () => {
	// Neovim's default would hold this request, and every one after it, behind a hit-enter prompt in the attached editor.
	test("never holds requests behind a hit-enter prompt while an editor is attached", async ({
		editorServer,
		editor,
	}) => {
		const attachedEditor = await editorServer.connect();
		await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
		await within(editor.request("nvim_exec2", ['echo "one\\ntwo\\nthree"', {}]), 2000);
		expect(await within(editor.request("nvim_eval", ["1 + 1"]), 2000)).toBe(2);
		await attachedEditor.close();
	});

	test("wraps a notification rather than cutting off what it says", async ({ editorServer, editor }) => {
		const attachedEditor = await editorServer.connect();
		await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
		await editor.request("nvim_exec_lua", ["vim.notify(string.rep('a long notification ', 8))", []]);
		const lua = `for _, window in ipairs(vim.api.nvim_list_wins()) do
			if vim.bo[vim.api.nvim_win_get_buf(window)].filetype == "snacks_notif" then
				return { wrap = vim.wo[window].wrap, height = vim.api.nvim_win_get_height(window) }
			end
		end`;
		const deadline = Date.now() + 5000;
		let shown: { wrap: boolean; height: number } | null = null;
		while (!shown && Date.now() < deadline) {
			shown = await editor.request("nvim_exec_lua", [lua, []]);
			if (!shown) await new Promise((resolve) => setTimeout(resolve, 50));
		}
		expect(shown?.wrap).toBe(true);
		expect(shown?.height).toBeGreaterThan(1);
		await attachedEditor.close();
	});

	test("starts without an error", async ({ editor }) => {
		const { output } = await editor.request<{ output: string }>("nvim_exec2", ["messages", { output: true }]);
		expect(output).not.toMatch(/E\d+:|Error/);
	});

	// Without it, loading the file holds this request, and every one after it, behind the swap file's ATTENTION prompt.
	test("loads a file another Neovim has open, as the agent loads files, without asking", async ({
		editorServer,
		editor,
	}) => {
		const file = join(editorServer.home, "notes.txt");
		writeFileSync(file, "notes\n");
		const swapDir = (await editor.request<string>("nvim_get_option_value", ["directory", {}])).split(",")[0] ?? "";
		mkdirSync(swapDir, { recursive: true });
		// Another Neovim edits the file, with its swap file where the editor server looks.
		const other = spawn(castroNeovim.neovim, ["--clean", "--headless", "--cmd", `set directory=${swapDir}`, file], {
			stdio: "ignore",
		});
		try {
			const deadline = Date.now() + 10_000;
			while (!readdirSync(swapDir).some((name) => name.includes("notes.txt"))) {
				if (Date.now() > deadline) throw new Error("The other Neovim made no swap file");
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			const attachedEditor = await editorServer.connect();
			await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
			await within(editor.request("nvim_exec_lua", ["vim.fn.bufload(vim.fn.bufadd(...))", [file]]), 3000);
			expect(await within(editor.request("nvim_eval", ["1 + 1"]), 2000)).toBe(2);
			await attachedEditor.close();
		} finally {
			other.kill("SIGKILL");
		}
	});

	test("loads every plugin from the plugin folder castro update installed", async ({ editor }) => {
		const runtimePath = await editor.request<string[]>("nvim_list_runtime_paths");
		const site = join(castroNeovim.plugins, "nvim", "site", "pack", "core", "opt");
		for (const plugin of PLUGINS) expect(runtimePath).toContain(join(site, plugin));
		// Nothing installs or updates plugins in an editor server, so vim.pack is never even loaded.
		expect(await editor.request("nvim_exec_lua", ["return package.loaded['vim.pack'] ~= nil", []])).toBe(false);
	});

	test("has the configured languages' parsers, compiled when castro update installed the plugins", async ({
		editor,
	}) => {
		for (const language of ["c_sharp", "typescript", "tsx", "python", "json", "xml"]) {
			expect(await editor.request("nvim_exec_lua", ["return vim.treesitter.language.add(...)", [language]])).toBe(true);
		}
	});

	test("finds blink.cmp's fuzzy matcher where Castro put it, rather than downloading one", async ({ editor }) => {
		expect(await editor.request("nvim_exec_lua", ["return (pcall(require, 'blink.cmp.fuzzy.rust'))", []])).toBe(true);
	});

	test("keeps its files in Castro's folders whatever the environment says", async ({ editorServer, editor }) => {
		const lua =
			"local p = {} for _, w in ipairs({ 'config', 'data', 'state', 'cache' }) do p[w] = vim.fn.stdpath(w) end p.shada = vim.o.shadafile p.packlockfile = vim.go.packlockfile return p";
		const editorHome = join(editorServer.home, ".castro", "nvim");
		expect(await editor.request("nvim_exec_lua", [lua, []])).toEqual({
			config: join(castroNeovim.configHome, "nvim"),
			data: join(editorHome, "data", "nvim"),
			state: join(editorHome, "state", "nvim"),
			cache: join(editorHome, "cache", "nvim"),
			shada: join(editorHome, "state", "nvim", "shada", "main.shada"),
			// Only castro update installs plugins, from the configuration's lockfile.
			packlockfile: join(editorHome, "state", "nvim", "nvim-pack-lock.json"),
		});
	});
});

describe("Castro's Neovim beside yours", () => {
	test("never loads your Neovim configuration or plugins, and gives the programs it starts your environment", async () => {
		const server = await TestEditorServer.start({
			...castroNeovim,
			env: { XDG_CONFIG_HOME: "/your/config", NVIM_APPNAME: "mine" },
			prepareHome: (home) => {
				const yours = [
					join(home, ".config", "nvim", "plugin"),
					join(home, ".config", "mine", "plugin"),
					join(home, ".local", "share", "nvim", "site", "plugin"),
				];
				for (const dir of yours) {
					mkdirSync(dir, { recursive: true });
					writeFileSync(join(dir, "yours.lua"), "vim.g.yours_loaded = true\n");
				}
			},
		});
		try {
			const editor = await server.connect();
			expect(await editor.request("nvim_exec_lua", ["return vim.g.yours_loaded == nil", []])).toBe(true);
			const environment = await editor.request<Record<string, string>>("nvim_exec_lua", [
				`local seen = {}
				for _, name in ipairs({ "NVIM_APPNAME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "CASTRO_NEOVIM" }) do
					seen[name] = vim.trim(vim.fn.system({ "/bin/sh", "-c", "printf %s \\"$" .. name .. "\\"" }))
				end
				return seen`,
				[],
			]);
			expect(environment).toEqual({
				NVIM_APPNAME: "mine",
				XDG_CONFIG_HOME: "/your/config",
				XDG_DATA_HOME: "",
				CASTRO_NEOVIM: "",
			});
			await editor.close();
		} finally {
			await server.stop();
		}
	});
});

describe("Castro's Neovim steps", () => {
	// castro update runs the installer of the version you have, which installs the new version's plugins with the new
	// version's configuration: 0.1.0's asks for no result of installing plugins, so a configuration that needs one hung.
	test("quit when the installer of an older version asks for no result", { timeout: 30_000 }, async () => {
		const editorHome = mkdtempSync(join(tmpdir(), "castro-old-step-"));
		try {
			const folders = { configHome: castroNeovim.configHome, plugins: castroNeovim.plugins, editorHome };
			const env = neovimEnvironment(process.env, folders, "list-keys");
			const ran = spawnSync(castroNeovim.neovim, ["--headless", "-u", neovimInit(folders.configHome)], {
				env,
				encoding: "utf8",
				timeout: 20_000,
			});
			expect(ran.signal, ran.stderr).toBe(null);
			expect(ran.stderr).not.toMatch(/E\d+:|Error/);
		} finally {
			rmSync(editorHome, { recursive: true, force: true });
		}
	});
});

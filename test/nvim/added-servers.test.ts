import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { TestEditorServer } from "../support/editor-server.ts";
import { castroNeovim, test } from "./fixtures.ts";
import { open, waitFor, waitForAttached } from "./language-servers.ts";

// A first run downloads mason's registry release and each server.
const INSTALL = { timeout: 180_000 };

describe("language servers you add", () => {
	test(
		"are offered for a file type no server handles, to someone looking at it",
		INSTALL,
		async ({ editorServer, editor }) => {
			const file = join(editorServer.home, "settings.toml");
			writeFileSync(file, 'name = "castro"\n');
			// Opened with no editor attached, as the agent opens files, it is not offered.
			await open(editor, file);
			expect(await waitFor(editor, "return _G.offer ~= nil", [], 3000)).toBe(false);
			await editor.request("nvim_command", ["bwipeout"]);

			const attachedEditor = await editorServer.connect();
			await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
			// What the offer asks, answered with "Never for toml"; set once snacks.nvim has made its picker the one
			// vim.ui.select shows, which it does when the first editor attaches.
			expect(await waitFor(editor, "return vim.ui.select == Snacks.picker.select", [], 10_000)).toBe(true);
			await editor.request("nvim_exec_lua", [
				`vim.ui.select = function(items, opts, choose)
					_G.offer = { items = items, prompt = opts.prompt }
					choose(items[#items], #items)
				end`,
				[],
			]);
			await open(editor, file);
			expect(await waitFor(editor, "return _G.offer ~= nil")).toBe(true);
			const offer = await editor.request<{ items: string[]; prompt: string }>("nvim_exec_lua", ["return _G.offer", []]);
			expect(offer.prompt).toBe("Install a language server for toml?");
			expect(offer.items).toContain("taplo");
			expect(offer.items.slice(-2)).toEqual(["Not now", "Never for toml"]);
			const choices = JSON.parse(readFileSync(join(editorServer.home, ".castro", "language-servers.json"), "utf8"));
			expect(choices).toEqual({ added: [], declined: ["toml"] });
			await attachedEditor.close();
		},
	);

	test("are installed by mason from the pinned registry, and kept", INSTALL, async ({ editorServer, editor }) => {
		writeFileSync(join(editorServer.home, "settings.toml"), 'name = "castro"\n');
		await editor.request("nvim_exec_lua", ["require('castro.added_servers').add('taplo')", []]);
		const buffer = await open(editor, join(editorServer.home, "settings.toml"));
		await waitForAttached(editorServer, editor, buffer, "taplo");
		const cmd = await editor.request<string[]>("nvim_exec_lua", [
			"return vim.lsp.get_clients({ name = 'taplo' })[1].config.cmd",
			[],
		]);
		expect(cmd[0]).toMatch(new RegExp(`^${castroNeovim.toolsDir}/mason/taplo@[^/]+/bin/taplo$`));
		const choices = JSON.parse(readFileSync(join(editorServer.home, ".castro", "language-servers.json"), "utf8"));
		expect(choices).toEqual({ added: ["taplo"], declined: [] });
	});

	test("start in a later editor server on the first file of their type", INSTALL, async () => {
		const server = await TestEditorServer.start({
			...castroNeovim,
			prepareHome: (home) => {
				mkdirSync(join(home, ".castro"));
				writeFileSync(join(home, ".castro", "language-servers.json"), '{ "added": ["taplo"], "declined": [] }');
				writeFileSync(join(home, "settings.toml"), 'name = "castro"\n');
			},
		});
		try {
			const editor = await server.connect();
			const buffer = await open(editor, join(server.home, "settings.toml"));
			await waitForAttached(server, editor, buffer, "taplo");
			await editor.close();
		} finally {
			await server.stop();
		}
	});

	test("that run on Node run on Castro's own", INSTALL, async ({ editorServer, editor }) => {
		writeFileSync(join(editorServer.home, "config.yaml"), "name: castro\n");
		await editor.request("nvim_exec_lua", ["require('castro.added_servers').add('yaml-language-server')", []]);
		const buffer = await open(editor, join(editorServer.home, "config.yaml"));
		await waitForAttached(editorServer, editor, buffer, "yamlls");
		// The server is the editor server's one child process, and the program it runs is Castro's Node.
		const children = await editor.request<number[]>("nvim_get_proc_children", [
			await editor.request<number>("nvim_call_function", ["getpid", []]),
		]);
		const programs = children.map((pid) =>
			execFileSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"], { encoding: "utf8" })
				.split("\n")
				.find((line) => line.startsWith("n"))
				?.slice(1),
		);
		expect(programs).toEqual([realpathSync(castroNeovim.castro.node)]);
	});
});

import { spawnSync } from "node:child_process";
import { constants, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { logFile } from "../../src/log.ts";
import { TestEditorServer } from "../support/editor-server.ts";
import { castroNeovim, test } from "./fixtures.ts";
import { open, waitFor, waitForAttached } from "./language-servers.ts";

// A first run installs each language server from its pinned release, which takes a while on a slow network.
const INSTALL = { timeout: 180_000 };

/** Asks again until the answer satisfies done, for up to a minute, and returns the last answer. */
async function eventually<T>(ask: () => Promise<T>, done: (answer: T) => boolean): Promise<T> {
	const deadline = Date.now() + 60_000;
	let answer = await ask();
	while (!done(answer) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 250));
		answer = await ask();
	}
	return answer;
}

/** The LSP definitions of the symbol at a position (0-based), as "file:line" strings. */
async function definitions(editor: EditorConnection, buffer: number, line: number, character: number) {
	return editor.request<string[]>("nvim_exec_lua", [
		`local buffer, line, character = ...
		local params = { textDocument = { uri = vim.uri.from_buf(buffer) }, position = { line = line, character = character } }
		local found = {}
		for _, response in pairs(vim.lsp.buf_request_sync(buffer, 'textDocument/definition', params, 60000) or {}) do
			local results = response.result or {}
			if results.uri or results.targetUri then results = { results } end
			for _, result in ipairs(results) do
				local range = result.targetSelectionRange or result.range
				table.insert(found, vim.fs.basename(vim.uri.to_fname(result.targetUri or result.uri)) .. ':' .. range.start.line)
			end
		end
		return found`,
		[buffer, line, character],
	]);
}

describe("languages", () => {
	test(
		"TypeScript gets vtsls, installed on first use and run on Castro's Node",
		INSTALL,
		async ({ editorServer, editor }) => {
			const project = join(editorServer.home, "project");
			mkdirSync(project);
			writeFileSync(join(project, "tsconfig.json"), '{ "compilerOptions": { "strict": true } }\n');
			writeFileSync(join(project, "greet.ts"), 'export function greet(name: string) {\n  return "Hi " + name;\n}\n');
			writeFileSync(join(project, "main.ts"), 'import { greet } from "./greet";\ngreet("you");\n');
			const buffer = await open(editor, join(project, "main.ts"));
			await waitForAttached(editorServer, editor, buffer, "vtsls");
			// Until vtsls has loaded the project, it answers with the import, the only definition it knows yet.
			expect(
				await eventually(
					() => definitions(editor, buffer, 1, 1),
					(found) => found.includes("greet.ts:0"),
				),
			).toContain("greet.ts:0");
			const cmd = await editor.request<string[]>("nvim_exec_lua", [
				"return vim.lsp.get_clients({ name = 'vtsls' })[1].config.cmd",
				[],
			]);
			expect(cmd[0]).toBe(castroNeovim.castro.node);
			expect(
				await editor.request("nvim_exec_lua", ["return vim.treesitter.highlighter.active[...] ~= nil", [buffer]]),
			).toBe(true);
		},
	);

	test(
		"Python gets basedpyright and ruff, with hovers from basedpyright alone",
		INSTALL,
		async ({ editorServer, editor }) => {
			const project = join(editorServer.home, "project");
			mkdirSync(project);
			writeFileSync(join(project, "pyproject.toml"), '[project]\nname = "sample"\nversion = "0.1.0"\n');
			writeFileSync(join(project, "main.py"), "import os\n\n\ndef greet(name):\n    return name\n\n\ngreet('you')\n");
			const buffer = await open(editor, join(project, "main.py"));
			await waitForAttached(editorServer, editor, buffer, "basedpyright");
			await waitForAttached(editorServer, editor, buffer, "ruff");
			expect(await definitions(editor, buffer, 7, 1)).toContain("main.py:3");
			// ruff reports the unused import.
			expect(
				await waitFor(
					editor,
					"return vim.iter(vim.diagnostic.get(args[1])):any(function(d) return d.source == 'Ruff' and d.code == 'F401' end)",
					[buffer],
					60_000,
				),
			).toBe(true);
			expect(
				await editor.request("nvim_exec_lua", [
					"return vim.lsp.get_clients({ name = 'ruff' })[1].server_capabilities.hoverProvider",
					[],
				]),
			).toBe(false);
		},
	);

	test(
		"A language server that quits unexpectedly starts again in its files, three times in three minutes, but one stopped on purpose stays stopped",
		INSTALL,
		async ({ editorServer, editor }) => {
			const project = join(editorServer.home, "project");
			mkdirSync(project);
			writeFileSync(join(project, "pyproject.toml"), '[project]\nname = "sample"\nversion = "0.1.0"\n');
			writeFileSync(join(project, "main.py"), "print('hi')\n");
			const buffer = await open(editor, join(project, "main.py"));
			await waitForAttached(editorServer, editor, buffer, "basedpyright");
			await waitForAttached(editorServer, editor, buffer, "ruff");
			await editor.request("nvim_exec_lua", [
				"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
				[],
			]);
			const said = () => editor.request<string[]>("nvim_exec_lua", ["return _G.said", []]);
			const clientOf = (name: string) =>
				editor.request<number | null>("nvim_exec_lua", [
					`local client = vim.lsp.get_clients({ bufnr = ..., name = '${name}' })[1] return client and client.id`,
					[buffer],
				]);

			await editor.request("nvim_exec_lua", ["vim.lsp.get_clients({ name = 'basedpyright' })[1]:stop()", []]);
			const neovim = await editor.request<number>("nvim_call_function", ["getpid", []]);
			for (let crash = 1; crash <= 3; crash++) {
				const before = await clientOf("ruff");
				process.kill(childNamed(neovim, "ruff"), "SIGKILL");
				const again = `local client = vim.lsp.get_clients({ bufnr = args[1], name = 'ruff' })[1] return client ~= nil and client.id ~= ${before}`;
				expect(await waitFor(editor, again, [buffer], 30_000)).toBe(true);
			}
			expect(await said()).toContain("ruff quit unexpectedly, so Castro started it again");

			process.kill(childNamed(neovim, "ruff"), "SIGKILL");
			const leftStopped =
				"ruff quit unexpectedly again, after starting again 3 times in 3 minutes, so Castro leaves it stopped; :edit starts it in a file";
			expect(await waitFor(editor, "return vim.list_contains(_G.said, args[1])", [leftStopped], 30_000)).toBe(true);
			await new Promise((resolve) => setTimeout(resolve, 2000));
			expect(await clientOf("ruff")).toBeNull();
			expect(await clientOf("basedpyright")).toBeNull();
			const log = readFileSync(logFile(editorServer.home), "utf8");
			expect(log).toMatch(/editor: ruff quit unexpectedly \(exit code 0, signal 9\)/);
			expect(log).toMatch(/editor: started ruff again/);
			expect(log).not.toMatch(/basedpyright quit unexpectedly/);

			// It starts again in a file, as it says.
			await editor.request("nvim_command", ["edit"]);
			await waitForAttached(editorServer, editor, buffer, "ruff");
		},
	);
});

/** The process a program started that runs a program of a name. */
function childNamed(parent: number, name: string): number {
	const found = spawnSync("/usr/bin/pgrep", ["-P", String(parent), "-x", name], { encoding: "utf8" }).stdout.trim();
	const pid = Number(found.split("\n")[0]);
	if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`No ${name} runs under ${parent}`);
	return pid;
}

describe("Tree-sitter parsers beyond the configured languages", () => {
	test("are compiled the first time a file of their type opens, then highlight it", INSTALL, async () => {
		// A copy of the plugin folder, so the parser is compiled in this test whatever earlier runs compiled.
		const copy = realpathSync(mkdtempSync(join(tmpdir(), "castro-plugins-")));
		cpSync(castroNeovim.plugins, join(copy, "plugins"), { recursive: true, mode: constants.COPYFILE_FICLONE });
		// Without Go's parser, which an earlier test that opened a Go file compiled into the shared plugin folder.
		const site = join(copy, "plugins", "nvim", "site");
		for (const path of ["parser/go.so", "parser-info/go.revision", "queries/go"]) {
			rmSync(join(site, path), { recursive: true, force: true });
		}
		const server = await TestEditorServer.start({ ...castroNeovim, plugins: join(copy, "plugins") });
		try {
			const editor = await server.connect();
			writeFileSync(join(server.home, "main.go"), "package main\n\nfunc main() {}\n");
			const buffer = await open(editor, join(server.home, "main.go"));
			expect(await editor.request("nvim_exec_lua", ["return vim.treesitter.language.add('go') == true", []])).toBe(
				false,
			);
			expect(await waitFor(editor, "return vim.treesitter.highlighter.active[args[1]] ~= nil", [buffer])).toBe(true);
			await editor.close();
		} finally {
			await server.stop();
			rmSync(copy, { recursive: true, force: true });
		}
	});
});

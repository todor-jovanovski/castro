import { constants, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { TestEditorServer } from "../support/editor-server.ts";
import { castroNeovim, test } from "./fixtures.ts";

// A first run installs each language server from its pinned release, which takes a while on a slow network.
const INSTALL = { timeout: 180_000 };

/** Lua run in the editor server, waiting there until a condition holds; returns whether it did. */
function waitFor(editor: EditorConnection, condition: string, args: unknown[] = [], ms = 150_000) {
	return editor.request<boolean>("nvim_exec_lua", [
		`local args = { ... } return vim.wait(${ms}, function() ${condition} end, 100)`,
		args,
	]);
}

/** Opens a file in the editor server, as the agent and the editor do, and returns its buffer number. */
async function open(editor: EditorConnection, path: string): Promise<number> {
	await editor.request("nvim_command", [`edit ${path}`]);
	return editor.request<number>("nvim_get_current_buf");
}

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

const attached = (name: string) => `return #vim.lsp.get_clients({ bufnr = args[1], name = '${name}' }) > 0`;

/** The LSP definitions of the symbol at a position (0-based), as "file:line" strings. */
async function definitions(editor: EditorConnection, buffer: number, line: number, character: number) {
	return editor.request<string[]>("nvim_exec_lua", [
		`local buffer, line, character = ...
		local params = { textDocument = { uri = vim.uri_from_bufnr(buffer) }, position = { line = line, character = character } }
		local found = {}
		for _, response in pairs(vim.lsp.buf_request_sync(buffer, 'textDocument/definition', params, 60000) or {}) do
			local results = response.result or {}
			if results.uri or results.targetUri then results = { results } end
			for _, result in ipairs(results) do
				local range = result.targetSelectionRange or result.range
				table.insert(found, vim.fs.basename(vim.uri_to_fname(result.targetUri or result.uri)) .. ':' .. range.start.line)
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
			expect(await waitFor(editor, attached("vtsls"), [buffer])).toBe(true);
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
			expect(await waitFor(editor, attached("basedpyright"), [buffer])).toBe(true);
			expect(await waitFor(editor, attached("ruff"), [buffer])).toBe(true);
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
});

describe("Tree-sitter parsers beyond the configured languages", () => {
	test("are compiled the first time a file of their type opens, then highlight it", INSTALL, async () => {
		// A copy of the plugin folder, so the parser is compiled in this test whatever earlier runs compiled.
		const copy = realpathSync(mkdtempSync(join(tmpdir(), "castro-plugins-")));
		cpSync(castroNeovim.plugins, join(copy, "plugins"), { recursive: true, mode: constants.COPYFILE_FICLONE });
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

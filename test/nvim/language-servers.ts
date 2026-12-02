// What the tests of language servers share: waiting in the editor server, opening files as the agent does, and failing
// with what the editor server knows when a language server does not attach.
import type { EditorConnection } from "../../src/editor/rpc.ts";
import type { TestEditorServer } from "../support/editor-server.ts";

/** Lua run in the editor server, waiting there until a condition holds; returns whether it did. */
export function waitFor(editor: EditorConnection, condition: string, args: unknown[] = [], ms = 150_000) {
	return editor.request<boolean>("nvim_exec_lua", [
		`local args = { ... } return vim.wait(${ms}, function() ${condition} end, 100)`,
		args,
	]);
}

/** Opens a file in the editor server, as the agent and the editor do, and returns its buffer number. */
export async function open(editor: EditorConnection, path: string): Promise<number> {
	await editor.request("nvim_command", [`edit ${path}`]);
	return editor.request<number>("nvim_get_current_buf");
}

/**
 * Waits for a language server to attach to a buffer, which a first run installs it for, and fails with what the editor
 * server knows of why it did not.
 */
export async function waitForAttached(
	server: TestEditorServer,
	editor: EditorConnection,
	buffer: number,
	name: string,
): Promise<void> {
	const attached = `return #vim.lsp.get_clients({ bufnr = args[1], name = '${name}' }) > 0`;
	if (await waitFor(editor, attached, [buffer])) return;
	throw new Error(`${name} did not attach:\n${await server.languageServersState(editor, buffer)}`);
}

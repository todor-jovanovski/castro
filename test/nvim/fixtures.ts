import { join } from "node:path";
import { test as base, inject } from "vitest";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { TestEditorServer } from "../support/editor-server.ts";

/** The Neovim configuration in the built package, which is what editor servers run. */
export const castroNeovimConfig = join(inject("castroPackage"), "nvim", "init.lua");
/** Castro's pinned Neovim. */
export const neovimProgram = inject("neovimProgram");

export const test = base.extend<{ editorServer: TestEditorServer; editor: EditorConnection }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	editorServer: async ({}, use) => {
		const server = await TestEditorServer.start(neovimProgram, castroNeovimConfig);
		await use(server);
		await server.stop();
	},
	editor: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await use(connection);
		await connection.close();
	},
});

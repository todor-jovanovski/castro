import { join } from "node:path";
import { test as base, inject } from "vitest";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { TestEditorServer, type TestEditorServerOptions } from "../support/editor-server.ts";

/** Castro's pinned Neovim, with the built package's configuration and its installed plugins, as castro runs them. */
export const castroNeovim: TestEditorServerOptions = {
	neovim: inject("neovimProgram"),
	castro: { node: inject("nodeProgram"), script: join(inject("castroPackage"), "bin", "castro.js") },
	toolsDir: inject("toolsDir"),
	configHome: inject("castroPackage"),
	plugins: inject("editorPlugins"),
};

export const test = base.extend<{ editorServer: TestEditorServer; editor: EditorConnection }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	editorServer: async ({}, use) => {
		const server = await TestEditorServer.start(castroNeovim);
		await use(server);
		await server.stop();
	},
	editor: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await use(connection);
		await connection.close();
	},
});

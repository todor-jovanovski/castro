// Castro installed into a sandbox's home folder as you would install it, for the tests of what only an installed
// Castro does, such as starting editor servers.
import { join } from "node:path";
import { test as base, expect, inject } from "vitest";
import { liveEditorServers } from "../../src/editor/server.ts";
import { CastroSandbox, INSTALL_MS } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";

export const castroPackage = inject("castroPackage");

/** A sandbox whose editor servers are stopped with it. */
export const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(castroPackage);
		await use(sandbox);
		for (const record of liveEditorServers(sandbox.home)) {
			try {
				process.kill(record.pid, "SIGKILL");
			} catch {
				// It ended since it was found.
			}
		}
		await sandbox.dispose();
	},
});

/** Installs castro into the sandbox's home, as you would, and returns the environment of a shell that has it. */
export async function install(sandbox: CastroSandbox): Promise<Record<string, string>> {
	const env = {
		PATH: `${join(sandbox.home, ".local", "bin")}:${process.env.PATH}`,
		CASTRO_NODE_MIRROR: inject("nodeMirror"),
		CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
	};
	await seedEditorPlugins(sandbox.home, castroPackage);
	const installed = await sandbox.run(["update", "--from", castroPackage], { env, timeoutMs: INSTALL_MS });
	expect(installed.status, installed.stderr).toBe(0);
	return { ...sandbox.env, ...env };
}

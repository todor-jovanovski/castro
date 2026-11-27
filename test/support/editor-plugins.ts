// vitest global setup: Castro's Neovim plugins, installed from the repository's lockfile with Castro's own installer
// into .build/nvim-plugins/<id> unless they are there, as castro update installs them into ~/.castro.
// Tests that install Castro find them already there through seed-editor-plugins.ts, so only this setup downloads them.
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { withBuildLock } from "../../build/lock.ts";
import { repoDir, workDir } from "../../build/paths.ts";
import { castroNeovim } from "../../build/runtime-cache.ts";
import { pinnedNeovim } from "../../build/runtimes.ts";
import { editorPluginsId, installEditorPlugins } from "../../src/setup/editor-plugins.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** The plugin folder for the repository's plugin lockfile. */
		editorPlugins: string;
	}
}

export default async function setup(project: TestProject): Promise<void> {
	const neovim = await castroNeovim();
	const dir = join(workDir, "nvim-plugins");
	mkdirSync(dir, { recursive: true });
	// A copy of the configuration, so installing can never touch the repository's lockfile.
	const configHome = mkdtempSync(join(dir, ".config-"));
	try {
		cpSync(join(repoDir, "nvim"), join(configHome, "nvim"), { recursive: true });
		const target = join(dir, editorPluginsId(pinnedNeovim().version, configHome));
		await withBuildLock(() => installEditorPlugins({ neovim, configHome, target, stagingDir: dir }));
		project.provide("editorPlugins", target);
	} finally {
		rmSync(configHome, { recursive: true, force: true });
	}
}

// vitest global setup: Castro's Neovim plugins, installed from the repository's lockfiles with Castro's own installer
// into .build/nvim-plugins/<id> unless they are there, as castro update installs them into ~/.castro, with the tools
// that takes kept in .build/tools.
// Tests that install Castro find them already there through seed-editor-plugins.ts, so only this setup downloads them.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { withBuildLock } from "../../build/lock.ts";
import { repoDir, workDir } from "../../build/paths.ts";
import { castroNeovim, castroNode } from "../../build/runtime-cache.ts";
import { pinnedNeovim } from "../../build/runtimes.ts";
import { editorPluginsId, installEditorPlugins } from "../../src/editor/plugins.ts";
import { ensureTool } from "../../src/editor/tools/install.ts";
import { type LockedTool, readToolLockfile } from "../../src/editor/tools/lockfile.ts";
import { pruneTools } from "../../src/editor/tools/prune.ts";
import { DEBUG_TOOLS, SEARCH_TOOLS } from "./search-tools.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** The plugin folder for the repository's plugin lockfile. */
		editorPlugins: string;
		/** Where the tools the tests install are kept between runs, as ~/.castro/tools keeps them. */
		toolsDir: string;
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
		const toolsDir = join(workDir, "tools");
		const installer = { neovim, node: await castroNode(), configHome, toolsDir };
		await withBuildLock(async () => {
			await installEditorPlugins(installer, target, dir);
			// The editor's searches install these the first time; tests that search find them here.
			const tools = readToolLockfile(configHome);
			for (const name of [...SEARCH_TOOLS, ...DEBUG_TOOLS]) {
				await ensureTool(installer, name, tools.tools[name] as LockedTool);
			}
			// What earlier lockfiles installed.
			for (const entry of readdirSync(dir)) {
				if (!entry.startsWith(".") && join(dir, entry) !== target) rmSync(join(dir, entry), { recursive: true });
			}
			// The language servers the tests add are kept.
			pruneTools(toolsDir, [readToolLockfile(configHome)], ["taplo", "yaml-language-server"]);
		});
		project.provide("editorPlugins", target);
		project.provide("toolsDir", toolsDir);
	} finally {
		rmSync(configHome, { recursive: true, force: true });
	}
}

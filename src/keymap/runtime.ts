// What writing the keymap runs with, from the version of Castro this process runs: its build, which the key files
// record, and its own Neovim and plugins, whose keys the keymap is checked against.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultEditorHome } from "../editor/neovim-environment.ts";
import { herdrCli } from "../herdr/plugin.ts";
import { readCastroPackage } from "../setup/castro-package.ts";
import { installLayout } from "../setup/install-layout.ts";
import { NEOVIM } from "../setup/runtimes.ts";
import { keysPaths } from "./places.ts";
import type { KeysRuntime } from "./write.ts";

/** This version's keys runtime, for the environment castro was started with. */
export function thisKeysRuntime(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): KeysRuntime {
	const script = process.argv[1];
	if (!script) throw new Error("Castro cannot tell which of its versions this is");
	const versionDir = dirname(dirname(script));
	const pkg = readCastroPackage(versionDir);
	const neovim = join(versionDir, NEOVIM.dir, NEOVIM.program);
	const plugins = join(installLayout(home).editorPluginsDir, pkg.editorPlugins);
	return {
		paths: keysPaths(home, env),
		env,
		herdr: herdrCli(env),
		build: pkg.build,
		// A build run from where it was built has no Neovim of its own; installed, it has one with its plugins.
		neovim:
			existsSync(neovim) && existsSync(plugins)
				? { neovim, configHome: versionDir, plugins, editorHome: defaultEditorHome(home) }
				: undefined,
	};
}

// What an editor server runs with, taken from the installed version of Castro this process runs from.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readCastroPackage } from "../setup/castro-package.ts";
import { installLayout } from "../setup/install-layout.ts";
import { NEOVIM, NODE } from "../setup/runtimes.ts";
import type { EditorServerRuntime } from "./server.ts";

export function thisCastroRuntime(home: string = homedir()): EditorServerRuntime {
	const script = process.argv[1];
	if (!script) throw new Error("Castro cannot tell which of its versions this is");
	const versionDir = dirname(dirname(script));
	const neovim = join(versionDir, NEOVIM.dir, NEOVIM.program);
	if (!existsSync(neovim)) {
		throw new Error(
			"Editor servers run from an installed Castro, with its own Neovim; install this build with castro update --from",
		);
	}
	const pkg = readCastroPackage(versionDir);
	const layout = installLayout(home);
	return {
		build: pkg.build,
		versionDir,
		neovim,
		neovimVersion: pkg.neovim.version,
		plugins: join(layout.editorPluginsDir, pkg.editorPlugins),
		node: join(versionDir, NODE.dir, NODE.program),
		script,
		toolsDir: layout.toolsDir,
		languageServers: layout.languageServers,
		home,
		env: process.env,
	};
}

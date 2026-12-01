// What an editor server runs with, taken from the installed version of Castro this process runs from.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readCastroPackage, thisPackageDir } from "../setup/castro-package.ts";
import { installLayout } from "../setup/install-layout.ts";
import { NEOVIM, NODE } from "../setup/runtimes.ts";
import type { EditorServerRuntime } from "./server.ts";

export function thisCastroRuntime(home: string = homedir()): EditorServerRuntime {
	const versionDir = thisPackageDir();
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
		script: join(versionDir, "bin", "castro.js"),
		toolsDir: layout.toolsDir,
		languageServers: layout.languageServers,
		home,
		env: process.env,
	};
}

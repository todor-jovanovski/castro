// npm run lock-plugins [-- --update]: brings nvim/nvim-pack-lock.json in line with the plugins nvim/lua/castro/plugins.lua
// lists, installing new ones at their newest allowed version and dropping removed ones; with --update, it also moves
// every plugin to its newest allowed version. Runs Castro's pinned Neovim on the repository's own configuration, with
// the plugins kept in .build/nvim-lock-plugins between runs.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { neovimEnvironment, neovimInit } from "../src/editor/neovim-environment.ts";
import { runNeovim } from "../src/setup/editor-plugins.ts";
import { repoDir, workDir } from "./paths.ts";
import { castroNeovim } from "./runtime-cache.ts";

const update = process.argv.includes("--update");
const neovim = await castroNeovim();
const editorHome = mkdtempSync(join(workDir, "nvim-lock-home-"));
try {
	const folders = { configHome: repoDir, plugins: join(workDir, "nvim-lock-plugins"), editorHome };
	await runNeovim(neovim, neovimEnvironment(process.env, folders, "lock-plugins", { update }), {
		args: ["--headless", "-u", neovimInit(repoDir)],
		timeoutMs: 10 * 60_000,
		what: "Locking Castro's Neovim plugins",
	});
	console.log("nvim/nvim-pack-lock.json is up to date; git diff shows what changed.");
} finally {
	rmSync(editorHome, { recursive: true, force: true });
}

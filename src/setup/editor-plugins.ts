// Castro's Neovim plugins, installed once per plugin lockfile into ~/.castro/install/nvim-plugins/<id> and shared by
// the installed versions with that lockfile (ADR-0018). The id covers everything the folder's contents depend on.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { neovimEnvironment, neovimInit } from "../editor/neovim-environment.ts";

/** vim.pack's lockfile, inside a config home. */
export function pluginLockfile(configHome: string): string {
	return join(configHome, "nvim", "nvim-pack-lock.json");
}

/** The id of the plugin folder for a configuration's lockfile, on the Neovim that installs and loads it. */
export function editorPluginsId(neovimVersion: string, configHome: string): string {
	const hash = createHash("sha256");
	hash.update(`neovim ${neovimVersion}\n`);
	hash.update(readFileSync(pluginLockfile(configHome)));
	return hash.digest("hex").slice(0, 16);
}

export interface InstallPluginsOptions {
	/** The Neovim to install with. */
	neovim: string;
	/** The configuration whose lockfile is installed; its lockfile must not change. */
	configHome: string;
	/** The plugin folder to create; nothing is done if it exists. */
	target: string;
	/** Where to install before moving into place. */
	stagingDir: string;
	log?: (line: string) => void;
	/** How long the install may take, for a slow network. */
	timeoutMs?: number;
}

/**
 * Installs the plugins a configuration's lockfile pins into target, in staging first, so target only ever holds a
 * complete install. The caller holds the lock that guards target's folder.
 */
export async function installEditorPlugins(options: InstallPluginsOptions): Promise<void> {
	const { target, configHome } = options;
	if (existsSync(target)) return;
	options.log?.("Installing Castro's Neovim plugins");
	mkdirSync(options.stagingDir, { recursive: true });
	const staging = mkdtempSync(join(options.stagingDir, "nvim-plugins-"));
	const lockfile = readFileSync(pluginLockfile(configHome));
	try {
		const folders = { configHome, plugins: join(staging, "plugins"), editorHome: join(staging, "editor") };
		await runNeovim(options.neovim, neovimEnvironment(process.env, folders, "install-plugins"), {
			args: ["--headless", "-u", neovimInit(configHome)],
			timeoutMs: options.timeoutMs ?? 10 * 60_000,
			what: "Installing Castro's Neovim plugins",
		});
		if (!readFileSync(pluginLockfile(configHome)).equals(lockfile)) {
			throw new Error("Installing Castro's Neovim plugins changed their lockfile, so they are not what it pins");
		}
		mkdirSync(join(target, ".."), { recursive: true });
		renameSync(folders.plugins, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** Runs Neovim to completion, failing with what it printed to stderr. */
export function runNeovim(
	neovim: string,
	env: NodeJS.ProcessEnv,
	options: { args: string[]; timeoutMs: number; what: string; cwd?: string },
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(neovim, options.args, { env, cwd: options.cwd, stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(new Error(`${options.what} could not start Neovim: ${error.message}`));
		});
		child.once("exit", (code, signal) => {
			clearTimeout(timer);
			if (code === 0) return resolve();
			const why =
				signal === "SIGKILL" ? `took longer than ${options.timeoutMs / 1000} s` : `failed (${code ?? signal})`;
			reject(new Error(`${options.what} ${why}${stderr.trim() ? `:\n${stderr.trim()}` : ""}`));
		});
	});
}

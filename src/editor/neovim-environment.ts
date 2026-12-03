// The environment Castro starts its Neovim with (ADR-0017): XDG folders of Castro's own, so Neovim never reads your
// Neovim configuration or plugins nor writes into your Neovim's folders, and, in CASTRO_NEOVIM, what Castro's
// configuration needs to know, including the caller's values of every variable changed here.
// nvim/lua/castro/environment.lua fixes Castro's folders, then puts those values back for the programs Neovim starts.
import { homedir } from "node:os";
import { join } from "node:path";
import type { Workspace } from "./workspace.ts";

/** The file keeping the language servers you added and the file types you declined offers for. */
export function defaultLanguageServersFile(home: string = homedir()): string {
	return join(home, ".castro", "language-servers.json");
}

/** Where Castro's Neovim keeps its data, state and cache, whichever version runs it. */
export function defaultEditorHome(home: string = homedir()): string {
	return join(home, ".castro", "nvim");
}

export type NeovimMode =
	| "editor-server"
	| "install-plugins"
	| "list-parsers"
	| "compile-parsers"
	| "install-mason"
	| "lock-plugins"
	| "list-keys";

/** What a mode needs besides the folders; nvim/lua/castro/environment.lua describes each. */
export interface NeovimSettings {
	/** For an editor server: how to run castro, for what it asks castro to do. */
	castro?: { node: string; script: string };
	/** For an editor server: where tools are installed, ~/.castro/tools. */
	toolsDir?: string;
	/** For an editor server: the file keeping the language servers you added. */
	languageServers?: string;
	/** For an editor server: its workspace. */
	workspace?: Workspace;
	/** For an editor server: Castro's log. */
	logFile?: string;
	/** For an editor server: the folder its workspace's set-aside changes live in. */
	setAsideDir?: string;
	/** For an editor server: how long it stays up unused. */
	idleStopMs?: number;
	/** For an editor server: the editor section of the keymap, which castro keys writes. */
	keysFile?: string;
	package?: string;
	masonRoot?: string;
	registry?: string;
	update?: boolean;
	languages?: string[];
	sources?: Record<string, string>;
	/** For every step: the file it writes its result to once it has finished. */
	output?: string;
}

export interface NeovimFolders {
	/** The folder holding Castro's configuration as `nvim/`: an installed version, or the repository. */
	configHome: string;
	/** The plugin folder for that configuration's lockfile, laid out as an XDG data folder. */
	plugins: string;
	/** Where Neovim keeps its own data, state and cache, such as undo history and ShaDa. */
	editorHome: string;
}

/** What Castro changes in Neovim's environment: the XDG folders, and what would point Neovim elsewhere. */
const REPLACED_VARIABLES = [
	"XDG_CONFIG_HOME",
	"XDG_CONFIG_DIRS",
	"XDG_DATA_HOME",
	"XDG_DATA_DIRS",
	"XDG_STATE_HOME",
	"XDG_CACHE_HOME",
	"NVIM_APPNAME",
	"NVIM_LOG_FILE",
	"VIMINIT",
] as const;

export function neovimEnvironment(
	caller: NodeJS.ProcessEnv,
	folders: NeovimFolders,
	mode: NeovimMode,
	settings: NeovimSettings = {},
): NodeJS.ProcessEnv {
	const env = { ...caller };
	const callerValues: Record<string, string | null> = {};
	for (const name of REPLACED_VARIABLES) {
		callerValues[name] = caller[name] ?? null;
		delete env[name];
	}
	// Installing and locking put plugins in the data folder, where vim.pack keeps them; everything else only loads
	// them from there, and keeps its own data apart, so the plugin folder stays as castro update left it.
	const dataHome =
		mode === "install-plugins" || mode === "lock-plugins" ? folders.plugins : join(folders.editorHome, "data");
	return {
		...env,
		XDG_CONFIG_HOME: folders.configHome,
		// Folders that never exist, so no system-wide configuration or plugin is found.
		XDG_CONFIG_DIRS: join(folders.editorHome, "no-config-dirs"),
		XDG_DATA_DIRS: join(folders.editorHome, "no-data-dirs"),
		XDG_DATA_HOME: dataHome,
		XDG_STATE_HOME: join(folders.editorHome, "state"),
		XDG_CACHE_HOME: join(folders.editorHome, "cache"),
		CASTRO_NEOVIM: JSON.stringify({ ...settings, mode, plugins: folders.plugins, caller: callerValues }),
	};
}

/** The configuration Neovim starts with, inside the config home. */
export function neovimInit(configHome: string): string {
	return join(configHome, "nvim", "init.lua");
}

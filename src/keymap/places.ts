// Where the keymap's files live (the spec's "Storage"): your keymap file, ~/.castro/keymap.toml, and in
// ~/.castro/keys the key settings Castro writes from it, with what you agreed to, except pi's keybindings.json, which
// lives in Castro's agent folder, where pi reads it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readJsonObject, updateJsonObject } from "../setup/json-file.ts";

export function keymapFilePath(home: string = homedir()): string {
	return join(home, ".castro", "keymap.toml");
}

export interface KeysPaths {
	home: string;
	keymapFile: string;
	dir: string;
	/** The editor section, in Neovim's notation, which castro.keymap maps. */
	editor: string;
	/** Castro's own actions of the agent section, in pi's notation, which Castro's agent registers as pi shortcuts. */
	agent: string;
	/** The Lua file the line in WezTerm's configuration loads. */
	wezterm: string;
	/** Castro's section in herdr's configuration, as Castro last wrote it, which the check of herdr's section expects. */
	herdrSection: string;
	state: string;
	/** pi's keybindings.json in Castro's agent folder. */
	piKeybindings: string;
	/** Held while Castro writes keys, so two writes never interleave. */
	lock: string;
}

export function keysPaths(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): KeysPaths {
	const dir = join(home, ".castro", "keys");
	return {
		home,
		keymapFile: keymapFilePath(home),
		dir,
		editor: join(dir, "editor.json"),
		agent: join(dir, "agent.json"),
		wezterm: join(dir, "wezterm.lua"),
		herdrSection: join(dir, "herdr.toml"),
		state: join(dir, "state.json"),
		piKeybindings: join(castroAgentDir(home, env), "keybindings.json"),
		lock: join(dir, "write.lock"),
	};
}

/** Castro's agent folder as pi finds it: CASTRO_CODING_AGENT_DIR when set, as pi's piConfig names it, or ~/.castro/agent. */
function castroAgentDir(home: string, env: NodeJS.ProcessEnv): string {
	const configured = env.CASTRO_CODING_AGENT_DIR;
	if (!configured) return join(home, ".castro", "agent");
	return configured === "~" || configured.startsWith("~/") ? join(home, configured.slice(1)) : resolve(configured);
}

/** What Castro remembers about the key settings it wrote. */
export interface KeysState {
	/**
	 * Whether you agreed to Castro's place in WezTerm's and herdr's configuration, asked once at the first interactive
	 * agent start and by castro keys; undefined until asked. castro keys --remove records that you said no.
	 */
	places?: "agreed" | "declined";
	/** The version of Castro that last wrote the key settings. */
	build?: string;
	/** The backups Castro kept before its first change to each file that is not its own, by what it changed. */
	backups: Partial<Record<"wezterm" | "herdr" | "pi", string>>;
	/** Whether Castro has written pi's keybindings.json, so the file there is its own. */
	piWritten: boolean;
}

export function readKeysState(paths: KeysPaths): KeysState {
	try {
		return stateOf(readJsonObject(paths.state) ?? {});
	} catch {
		return stateOf({});
	}
}

export function updateKeysState(paths: KeysPaths, change: (state: KeysState) => KeysState): void {
	updateJsonObject(paths.state, (current) => ({ ...change(stateOf(current)) }));
}

function stateOf(json: Record<string, unknown>): KeysState {
	const places = json.places === "agreed" || json.places === "declined" ? json.places : undefined;
	const backups = typeof json.backups === "object" && json.backups !== null ? json.backups : {};
	return {
		places,
		build: typeof json.build === "string" ? json.build : undefined,
		backups: Object.fromEntries(Object.entries(backups).filter(([, path]) => typeof path === "string")),
		piWritten: json.piWritten === true,
	};
}

/** A path beside a file for its backup that holds nothing yet. */
export function freeBackupPath(path: string): string {
	const first = `${path}.before-castro`;
	if (!existsSync(first)) return first;
	for (let attempt = 2; ; attempt++) {
		const next = `${first}.${attempt}`;
		if (!existsSync(next)) return next;
	}
}

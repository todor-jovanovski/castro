// The terminal's writer for WezTerm (the spec's "Keybindings"): Castro's own Lua file, ~/.castro/keys/wezterm.lua,
// which turns on the Kitty keyboard protocol, removes WezTerm's own key for each key the keymap uses and has WezTerm
// watch it, and one line in your WezTerm configuration that loads it, added only once you agree. The line goes just
// before the file's last top-level return of the configuration's variable; a file shaped otherwise gets no guess.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findExecutable } from "../processes.ts";
import { fromWeztermKey, isShortcut, type Key, keyId, parseKey, type WeztermKey, weztermKeys } from "./keys.ts";
import type { Keymap, TakenKey } from "./resolve.ts";

export interface Wezterm {
	/** WezTerm's command line, if it can be found. */
	cli?: string;
	/** The configuration file WezTerm loads, or the one Castro creates when there is none. */
	configFile: string;
}

/**
 * WezTerm, if it is installed: its command line, which WezTerm names to the programs in its panes even when it is
 * not on the PATH, and the configuration file it loads, as WEZTERM_CONFIG_FILE names it to them, or else the first
 * its own search finds.
 */
export function findWezterm(env: NodeJS.ProcessEnv, home: string): Wezterm | undefined {
	const cli =
		(env.WEZTERM_EXECUTABLE_DIR && findExecutable(join(env.WEZTERM_EXECUTABLE_DIR, "wezterm"), undefined)) ||
		findExecutable("wezterm", env.PATH) ||
		findExecutable("/Applications/WezTerm.app/Contents/MacOS/wezterm", undefined);
	const searched = [
		env.XDG_CONFIG_HOME && join(env.XDG_CONFIG_HOME, "wezterm", "wezterm.lua"),
		join(home, ".config", "wezterm", "wezterm.lua"),
		join(home, ".wezterm.lua"),
	].filter((path): path is string => !!path);
	const found = env.WEZTERM_CONFIG_FILE || searched.find((path) => existsSync(path));
	if (!cli && !found) return undefined;
	return { cli: cli || undefined, configFile: found || join(home, ".wezterm.lua") };
}

/** WezTerm's keys that follow the Mac's conventions, which count as taken rather than being removed. */
const MAC_CONVENTIONS: readonly [string, string][] = [
	["cmd+c", "copy"],
	["cmd+v", "paste"],
	["cmd+q", "quit"],
	["cmd+h", "hide"],
	["cmd+m", "minimize"],
];

export const WEZTERM_MAC_CONVENTIONS: readonly TakenKey[] = MAC_CONVENTIONS.map(([text, what]) => {
	const parsed = parseKey(text);
	if ("error" in parsed) throw new Error(parsed.error);
	return { key: parsed.key, by: `WezTerm (${what}, as on every Mac)` };
});

/**
 * The Esc chords WezTerm loses on macOS: Esc with Cmd or Ctrl, but for Ctrl+Esc alone. macOS offers them to WezTerm
 * as key equivalents rather than key presses, and WezTerm passes on only Ctrl+Esc from there, so no key assignment
 * reaches them either.
 */
export const WEZTERM_LOST_KEYS: readonly TakenKey[] = ["cmd", "ctrl", "cmd+ctrl"]
	.flatMap((held) => ["", "+alt", "+shift", "+alt+shift"].map((more) => `${held}${more}+esc`))
	.filter((text) => text !== "ctrl+esc")
	.map((text) => {
		const parsed = parseKey(text);
		if ("error" in parsed) throw new Error(parsed.error);
		return { key: parsed.key, by: "WezTerm (it loses Esc with Cmd or Ctrl on macOS)" };
	});

/**
 * Every shortcut the keymap binds, pi's own keys for its actions included, which WezTerm must not take for itself;
 * pi's keys without a modifier, such as enter, are keys WezTerm never takes.
 */
export function keymapKeys(keymap: Keymap): Key[] {
	const keys = new Map<string, Key>();
	for (const action of keymap.actions) {
		for (const bound of action.keys) if (isShortcut(bound.key)) keys.set(keyId(bound.key), bound.key);
	}
	return [...keys.values()];
}

/**
 * The keys Castro's file takes from WezTerm: every shortcut the keymap binds, pi's own keys included, but those WezTerm's
 * layer takes, your configuration's own above all. WezTerm keeps the last assignment of a key, and Castro's file adds
 * its removals after your configuration's keys, so removing such a key would remove yours. The keymap's own actions
 * never bind one, since it is taken, but pi's own keys are pi's whatever WezTerm does with them.
 */
export function weztermRemovals(keymap: Keymap, terminal: readonly TakenKey[]): Key[] {
	const taken = new Set(terminal.map((key) => keyId(key.key)));
	return keymapKeys(keymap).filter((key) => !taken.has(keyId(key)));
}

/** Castro's Lua file for WezTerm, which the line in your configuration loads, removing WezTerm's own keys for these. */
export function weztermLuaFile(removals: readonly Key[], path: string): string {
	const removed = removals.flatMap((key) =>
		weztermKeys(key).map(
			(wezterm) => `\t{ key = ${luaString(wezterm.key)}, mods = "${wezterm.mods}" }, -- ${keyId(key)}`,
		),
	);
	return `-- Castro's keys for WezTerm, which castro keys writes from Castro's keymap; edits here are lost on the next write.
-- Your WezTerm configuration loads it with one line, which castro keys --remove takes out.
local wezterm = require("wezterm")

-- WezTerm's own assignments of the keys Castro's keymap uses, removed so the keys reach herdr and the program in the
-- pane.
local removed = {
${removed.join("\n")}
}

return function(config)
\tlocal report = os.getenv("CASTRO_WEZTERM_REPORT")
\tif report then
\t\t-- castro keys reads what your configuration sets this way, with nothing of Castro's added to it.
\t\tlocal file = io.open(report, "w")
\t\tif file then
\t\t\tfile:write(wezterm.json_encode({ leader = config.leader }))
\t\t\tfile:close()
\t\tend
\t\treturn
\tend
\t-- Many of the keymap's keys, such as Ctrl+Option with a digit, a symbol or Shift, reach the program in a pane only
\t-- through the Kitty keyboard protocol.
\tconfig.enable_kitty_keyboard = true
\tconfig.keys = config.keys or {}
\tfor _, key in ipairs(removed) do
\t\ttable.insert(config.keys, { key = key.key, mods = key.mods, action = wezterm.action.DisableDefaultAssignment })
\tend
\t-- WezTerm watches only its configuration file and the files it requires, and this one is loaded with dofile.
\twezterm.add_to_config_reload_watch_list(${luaString(path)})
end
`;
}

/** A Lua string literal; JSON's escapes are Lua's too. */
function luaString(text: string): string {
	return JSON.stringify(text);
}

/** What finds the line in your configuration, wherever it is and however you changed the rest of it. */
const LINE_MARK = "/.castro/keys/wezterm.lua";

/** The line that loads Castro's file, given the variable your configuration returns; it does nothing without the file. */
export function castroLine(variable: string): string {
	return `do local castro = require("wezterm").home_dir .. "${LINE_MARK}"; local file = io.open(castro); if file then file:close(); dofile(castro)(${variable}) end end -- Castro's keys; castro keys --remove takes this line out`;
}

export function hasLine(config: string): boolean {
	return config.split("\n").some((line) => line.includes(LINE_MARK));
}

export function withoutLine(config: string): string {
	return config
		.split("\n")
		.filter((line) => !line.includes(LINE_MARK))
		.join("\n");
}

/** The configuration Castro creates when WezTerm has none. */
export const MINIMAL_CONFIG = `-- WezTerm's configuration (https://wezterm.org/config/files.html), created by Castro to load its keys.
local config = {}

${castroLine("config")}
return config
`;

/**
 * Your configuration with Castro's line just before its last top-level return of the configuration's variable, or,
 * for a file shaped otherwise, the line to add with where it goes.
 */
export function withLine(config: string): { config: string } | { line: string; where: string } {
	if (hasLine(config)) return { config };
	const lines = config.split("\n");
	let last = lines.length - 1;
	while (last >= 0 && (lines[last]?.trim() === "" || /^--(?!\[=*\[)/.test(lines[last]?.trim() ?? ""))) last--;
	const returned = /^return\s+([A-Za-z_][A-Za-z0-9_]*)\s*;?\s*(--.*)?$/.exec(lines[last] ?? "");
	if (!returned?.[1]) {
		return {
			line: castroLine("config"),
			where:
				"just before the line that returns your configuration, with your configuration's variable in place of config",
		};
	}
	lines.splice(last, 0, castroLine(returned[1]));
	return { config: lines.join("\n") };
}

/** What your WezTerm configuration takes, and what castro keys should say about it. */
export interface WeztermKeys {
	taken: TakenKey[];
	/** WezTerm's own key assignments, which it keeps until Castro's line removes those of the keymap's keys. */
	defaults: WeztermKey[];
	notes: string[];
}

/**
 * The keys your WezTerm configuration adds to WezTerm's own, its leader key, its keys that follow the Mac's
 * conventions and the Esc chords it loses, read with WezTerm's own show-keys. A leader is not among the keys it shows, so it is read through
 * Castro's file, once its line is in your configuration.
 */
export async function weztermTakenKeys(wezterm: Wezterm, env: NodeJS.ProcessEnv): Promise<WeztermKeys> {
	const taken = [...WEZTERM_MAC_CONVENTIONS, ...WEZTERM_LOST_KEYS];
	const notes: string[] = [];
	if (!wezterm.cli) {
		notes.push(
			"WezTerm's command line was not found, so Castro could not check the keys your WezTerm configuration adds.",
		);
		return { taken, defaults: [], notes };
	}
	let defaults: ShownKey[];
	try {
		defaults = parseShowKeys(await run(wezterm.cli, ["-n", "show-keys", "--lua"], env));
	} catch (error) {
		notes.push(`WezTerm could not list its own keys, so Castro could not check yours: ${(error as Error).message}`);
		return { taken, defaults: [], notes };
	}
	if (!existsSync(wezterm.configFile)) return { taken, defaults, notes };
	const work = mkdtempSync(join(tmpdir(), "castro-wezterm-"));
	try {
		const report = join(work, "report.json");
		let effective: ShownKey[];
		try {
			effective = parseShowKeys(
				await run(wezterm.cli, ["--config-file", wezterm.configFile, "show-keys", "--lua"], {
					...env,
					CASTRO_WEZTERM_REPORT: report,
				}),
			);
		} catch (error) {
			notes.push(
				`WezTerm could not read ${wezterm.configFile}, so Castro could not check its keys: ${(error as Error).message}`,
			);
			return { taken, defaults, notes };
		}
		const isDefault = new Set(defaults.map(shownId));
		for (const shown of effective) {
			if (isDefault.has(shownId(shown))) continue;
			const key = fromWeztermKey(shown);
			if (key) {
				taken.push({
					key,
					by: `your WezTerm configuration (${shown.action})`,
					fix: "take it out of your WezTerm configuration",
				});
			}
		}
		const leader = readLeader(report);
		const leaderKey = leader && fromWeztermKey(leader);
		if (leaderKey) {
			taken.push({
				key: leaderKey,
				by: "your WezTerm configuration's leader key",
				fix: "choose another leader key in your WezTerm configuration",
			});
		}
		// Castro's file writes the report, so without one Castro's line is not there to read the leader.
		else if (!existsSync(report) && effective.some((shown) => /LEADER/.test(shown.mods))) {
			notes.push(
				"Your WezTerm configuration has a leader key, which Castro checks once its line is in your configuration.",
			);
		}
		return { taken, defaults, notes };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

interface ShownKey extends WeztermKey {
	action: string;
}

const shownId = (shown: ShownKey) => `${shown.key}\n${shown.mods}\n${shown.action}`;

/** The direct key assignments in what wezterm show-keys --lua prints, before its key tables. */
export function parseShowKeys(lua: string): ShownKey[] {
	const keys = lua.split(/^\s*key_tables\s*=/m)[0] ?? "";
	const shown: ShownKey[] = [];
	for (const match of keys.matchAll(/^\s*\{ key = '((?:\\.|[^'\\])*)', mods = '([^']*)', action = (.*) \},\s*$/gm)) {
		const [, key = "", mods = "", action = ""] = match;
		shown.push({ key: key.replace(/\\(.)/g, "$1"), mods, action: action.replace(/^act\./, "") });
	}
	return shown;
}

function readLeader(report: string): WeztermKey | undefined {
	try {
		const { leader } = JSON.parse(readFileSync(report, "utf8")) as { leader?: { key?: unknown; mods?: unknown } };
		if (typeof leader?.key !== "string") return undefined;
		return { key: leader.key, mods: typeof leader.mods === "string" ? leader.mods : "NONE" };
	} catch {
		return undefined;
	}
}

function run(cli: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(cli, args, { env, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (error) return reject(new Error(stderr.trim().split("\n").at(-1) || error.message));
			resolve(stdout);
		});
	});
}

// What versions of Castro up to 0.9 set up on a Mac beside themselves, when Castro brought its own editor, keys, runs,
// debugger and herdr plugin, and which Casterm has the place of now (ADR-0030). As this version becomes current it takes
// back what they put into WezTerm and herdr, which a castro rollback to one of them puts there again. What they kept in
// Castro's own folder stays until none of them is installed, so that rollback works.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { runningFrom } from "../processes.ts";
import { projectsDir } from "../workspace.ts";
import type { InstallLayout } from "./install-layout.ts";

/** What marks the line they added to WezTerm's configuration. */
const WEZTERM_LINE = "/.castro/keys/wezterm.lua";
/** What marks the first and the last of the tables they added to herdr's. */
const HERDR_TABLE = "[[keys.command]]";
const HERDR_START = "# Castro's global shortcuts: start.";
const HERDR_END = "# Castro's global shortcuts: end.";
/** What the copy they kept of each file, from before they first changed it, is named with. */
const BACKUP = ".before-castro";

/** WezTerm's configuration without Castro's line. */
function withoutWeztermLine(config: string): string {
	return config
		.split("\n")
		.filter((line) => !line.includes(WEZTERM_LINE))
		.join("\n");
}

/** herdr's configuration without Castro's section, whose markers sit inside its first and its last table. */
function withoutHerdrSection(config: string): string {
	const lines = config.split("\n");
	const start = lines.findIndex((line) => line.startsWith(HERDR_START));
	const end = lines.findIndex((line, index) => index > start && line.startsWith(HERDR_END));
	if (start === -1 || end === -1) return config;
	let first = lines[start - 1]?.trim() === HERDR_TABLE ? start - 1 : start;
	// With the blank line before it.
	if (first > 0 && lines[first - 1]?.trim() === "") first--;
	lines.splice(first, end + 1 - first);
	return lines.join("\n");
}

/** Takes Castro's part out of a configuration file of yours; says whether there was one. */
function takeOut(file: string, without: (config: string) => string): boolean {
	if (!existsSync(file)) return false;
	const config = readFileSync(file, "utf8");
	const rest = without(config);
	if (rest === config) return false;
	writeFileAtomically(file, rest);
	const backup = `${file}${BACKUP}`;
	// The copy has nothing the file has not, unless you changed the file since.
	if (existsSync(backup) && readFileSync(backup, "utf8") === rest) rmSync(backup);
	return true;
}

/** Takes back what earlier versions put into WezTerm's and herdr's configuration and into herdr, saying what it did. */
export async function leaveOtherTools(
	say: (line: string) => void,
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
): Promise<void> {
	const configs = [env.XDG_CONFIG_HOME, join(home, ".config")].filter((dir) => dir !== undefined);
	const wezterm = [
		env.WEZTERM_CONFIG_FILE,
		...configs.map((dir) => join(dir, "wezterm", "wezterm.lua")),
		join(home, ".wezterm.lua"),
	];
	const herdr = [env.HERDR_CONFIG_PATH, ...configs.map((dir) => join(dir, "herdr", "config.toml"))];
	for (const file of new Set(wezterm)) {
		if (file && takeOut(file, withoutWeztermLine))
			say(`Took Castro's line out of ${file}, as Castro sets no keys now.`);
	}
	for (const file of new Set(herdr)) {
		if (file && takeOut(file, withoutHerdrSection))
			say(`Took Castro's shortcuts out of ${file}, as Castro has no herdr plugin now.`);
	}
	await unlinkHerdrPlugin(say, { bin: env.HERDR_BIN_PATH || "herdr", env });
}

/** Unlinks Castro's plugin from herdr, which it does only while it runs; elsewhere it stays listed, and does nothing. */
async function unlinkHerdrPlugin(
	say: (line: string) => void,
	{ bin, env }: { bin: string; env: NodeJS.ProcessEnv },
): Promise<void> {
	const herdr = (...args: string[]) =>
		new Promise<string | undefined>((resolve) => {
			execFile(bin, ["plugin", ...args], { env, timeout: 15_000 }, (error, stdout) =>
				resolve(error ? undefined : stdout),
			);
		});
	const listed = await herdr("list", "--plugin", "castro", "--json");
	if (!listed || JSON.parse(listed).result.plugins.length === 0) return;
	if (await herdr("unlink", "castro")) say("Unlinked Castro's plugin from herdr.");
	else say("herdr still lists Castro's plugin, which it unlinks only while it runs: herdr plugin unlink castro");
}

/** What only those versions use in ~/.castro. */
const KEPT = [
	...["install/neovim", "install/nvim-plugins", "nvim", "editor-servers", "tools", "language-servers.json"],
	...["keys", "keymap.toml", "herdr", "runs"],
];
/** And in the folder of each project: the C# solution you chose, the run file and the project's Chrome. */
const KEPT_BY_PROJECT = ["csharp.json", "runs.toml", "browser"];

/**
 * Removes what only those versions use from ~/.castro, once none of them is installed, which their link to a Neovim of
 * their own tells, and nothing runs from it, as a language server that Casterm took from there; says so if there was
 * anything. The unsaved changes their editor set aside are yours, so they stay.
 */
export function removeWhatEarlierVersionsKept(layout: InstallLayout): string | undefined {
	const list = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
	if (list(layout.versionsDir).some((build) => list(join(layout.versionsDir, build)).includes("neovim"))) return;
	const castro = dirname(layout.root);
	const projects = projectsDir(layout.home);
	const setAside = join(castro, "set-aside");
	const unsaved = list(setAside).length > 0;
	const kept = [
		...KEPT.map((name) => join(castro, name)),
		...list(projects).flatMap((project) => KEPT_BY_PROJECT.map((name) => join(projects, project, name))),
		...(unsaved ? [] : [setAside]),
	].filter((path) => existsSync(path));
	if (kept.length === 0 || kept.some(runningFrom())) return;
	for (const path of kept) rmSync(path, { recursive: true, force: true, maxRetries: 2 });
	return `Removed what only earlier versions of Castro used: Neovim with its plugins, their language servers, keys, run files and browsers. Casterm offers to install a language server it took from there.${
		unsaved ? ` The unsaved changes their editor set aside stay in ${setAside}.` : ""
	}`;
}

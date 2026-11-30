// The global section in herdr (the spec's "Keybindings"): herdr bindings that call the herdr plugin's actions, in a
// marked section at the end of herdr's config.toml, which herdr cannot include from elsewhere, added only once you
// agree. herdr writes config.toml itself, appending a section it lacks at the end, so Castro's section is found by its
// markers, not by its place. Each marker sits inside a table of Castro's, so herdr config reset-keys, which drops
// every keys table line by line up to the next table header, takes the whole section and leaves no marker behind.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { HerdrApi } from "../herdr/api.ts";
import { HERDR_PLUGIN_ID } from "../herdr/place.ts";
import type { HerdrCli } from "../herdr/plugin.ts";
import { fromHerdrKey, herdrKey } from "./keys.ts";
import type { Keymap, TakenKey } from "./resolve.ts";

/** herdr's config.toml, as herdr finds it. */
export function herdrConfigPath(env: NodeJS.ProcessEnv, home: string = homedir()): string {
	if (env.HERDR_CONFIG_PATH) return env.HERDR_CONFIG_PATH;
	return join(env.XDG_CONFIG_HOME || join(home, ".config"), "herdr", "config.toml");
}

const START = "# Castro's global shortcuts: start.";
const END = "# Castro's global shortcuts: end.";
const TABLE = "[[keys.command]]";

/** Castro's section, one binding per global action with keys, or undefined when none has any. */
export function herdrSection(keymap: Keymap): string | undefined {
	const bindings = keymap.actions
		.filter((action) => action.section === "global" && action.keys.length > 0)
		.map((action) => {
			const keys = action.keys.map((bound) => {
				const key = herdrKey(bound.key);
				if (!key) throw new Error(`herdr cannot bind ${action.name}'s key`);
				return tomlString(key);
			});
			return [
				TABLE,
				`key = [${keys.join(", ")}]`,
				`type = "plugin_action"`,
				`command = ${tomlString(`${HERDR_PLUGIN_ID}.${action.name}`)}`,
				`description = ${tomlString(`Castro: ${action.description}`)}`,
			];
		});
	if (bindings.length === 0) return undefined;
	bindings[0]?.splice(
		1,
		0,
		`${START} castro keys writes them from Castro's keymap; castro keys --remove takes them out.`,
	);
	bindings.at(-1)?.push(END);
	return bindings.map((lines) => lines.join("\n")).join("\n\n");
}

/** A TOML basic string; JSON's escapes are TOML's too. */
function tomlString(text: string): string {
	return JSON.stringify(text);
}

/** Whether a table's lines are one of Castro's bindings. */
function isCastroBinding(lines: readonly string[]): boolean {
	return lines[0]?.trim() === TABLE && lines.some((line) => /^\s*command\s*=\s*"castro\./.test(line));
}

const isHeader = (line: string) => /^\s*\[/.test(line);

/**
 * Where Castro's section is, as the indexes of its first and last line: from the table holding the start marker to
 * the end marker, or, should the end marker be gone, to the last of Castro's bindings that follow.
 */
function findSection(lines: readonly string[]): { first: number; last: number } | undefined {
	const start = lines.findIndex((line) => line.startsWith(START));
	if (start === -1) return undefined;
	const first = lines[start - 1]?.trim() === TABLE ? start - 1 : start;
	const end = lines.findIndex((line, index) => index > start && line.startsWith(END));
	if (end !== -1) return { first, last: end };
	let last = start;
	for (let index = start + 1; index < lines.length; index++) {
		if (!isHeader(lines[index] ?? "")) continue;
		let next = index + 1;
		while (next < lines.length && !isHeader(lines[next] ?? "")) next++;
		if (!isCastroBinding(lines.slice(index, next))) break;
		last = next - 1;
		index = next - 1;
	}
	while (last > first && lines[last]?.trim() === "") last--;
	return { first, last };
}

/** Castro's section as it is in herdr's configuration, if it is there. */
export function currentSection(config: string): string | undefined {
	const lines = config.split("\n");
	const found = findSection(lines);
	return found && lines.slice(found.first, found.last + 1).join("\n");
}

/**
 * herdr's configuration with Castro's section, if any, in place of the one it has, at its end; throws if the result
 * would not be TOML herdr can read, as when your configuration has keys.command as an inline array.
 */
export function withSection(config: string, section: string | undefined): string {
	const lines = config.split("\n");
	const found = findSection(lines);
	if (found) {
		// With the blank line Castro put before it.
		const first = found.first > 0 && lines[found.first - 1]?.trim() === "" ? found.first - 1 : found.first;
		lines.splice(first, found.last + 1 - first);
	}
	const rest = lines.join("\n").replace(/\s+$/, "");
	const result = section === undefined ? (rest ? `${rest}\n` : "") : rest ? `${rest}\n\n${section}\n` : `${section}\n`;
	if (section !== undefined) parse(result);
	return result;
}

/** Bindings that are not herdr's direct keys: navigate mode's, and one that only a remote herdr uses. */
const NOT_DIRECT = /^(navigate_|remote_image_paste$|prefix$|extra_prefixes$|command$|indexed$)/;

/**
 * herdr's direct keys, those that reach it without its prefix: the prefix itself, ctrl+b unless your configuration
 * sets another, and those your configuration binds directly, besides Castro's own bindings.
 */
export function herdrTakenKeys(config: string): TakenKey[] {
	const document = parse(config) as { keys?: Record<string, unknown> };
	const keys = document.keys ?? {};
	const taken: TakenKey[] = [];
	const add = (values: unknown, by: string, fix = "change it in your herdr configuration") => {
		for (const value of Array.isArray(values) ? values : [values]) {
			if (typeof value !== "string") continue;
			for (const key of fromHerdrKey(value)) taken.push({ key, by, fix });
		}
	};
	if (keys.prefix === undefined) add("ctrl+b", "herdr's prefix", "set another prefix in herdr's configuration");
	else add(keys.prefix, "your herdr configuration's prefix");
	add(keys.extra_prefixes, "your herdr configuration's prefix");
	for (const [name, value] of Object.entries(keys)) {
		if (!NOT_DIRECT.test(name)) add(value, `your herdr configuration (${name})`);
	}
	const indexed = keys.indexed as Record<string, unknown> | undefined;
	for (const [name, modifiers] of Object.entries(indexed ?? {})) {
		if (typeof modifiers === "string" && modifiers)
			add(`${modifiers}+1..9`, `your herdr configuration (indexed ${name})`);
	}
	for (const command of Array.isArray(keys.command) ? (keys.command as Record<string, unknown>[]) : []) {
		const castros = command.type === "plugin_action" && String(command.command).startsWith(`${HERDR_PLUGIN_ID}.`);
		if (castros) continue;
		add(command.key, `your herdr configuration (${String(command.description ?? command.command)})`);
	}
	return taken;
}

interface HerdrSession {
	name: string;
	running: boolean;
	socket_path: string;
}

/** Has every running herdr server reload its configuration, and says which could not. */
export async function reloadHerdrServers(cli: HerdrCli): Promise<{ reloaded: number; failed: string[] }> {
	let sessions: HerdrSession[];
	try {
		sessions = await listSessions(cli);
	} catch (error) {
		return { reloaded: 0, failed: [`its sessions, which herdr could not list: ${(error as Error).message}`] };
	}
	let reloaded = 0;
	const failed: string[] = [];
	await Promise.all(
		sessions
			.filter((session) => session.running)
			.map(async (session) => {
				try {
					await new HerdrApi(session.socket_path).request("server.reload_config");
					reloaded++;
				} catch (error) {
					failed.push(`${session.name}: ${(error as Error).message}`);
				}
			}),
	);
	return { reloaded, failed };
}

/** herdr's sessions, none when herdr is not installed. */
function listSessions(cli: HerdrCli): Promise<HerdrSession[]> {
	return new Promise((resolve, reject) => {
		execFile(cli.bin, ["session", "list", "--json"], { env: cli.env, timeout: 15_000 }, (error, stdout, stderr) => {
			if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return resolve([]);
			if (error) return reject(new Error(stderr.trim() || error.message));
			try {
				resolve((JSON.parse(stdout) as { sessions: HerdrSession[] }).sessions);
			} catch {
				reject(new Error(`herdr session list answered ${stdout.trim()}`));
			}
		});
	});
}

// The run file (CONTEXT.md): the agent's notes on how to run a project's apps, for what their own files cannot express.
// It is TOML, private as runs.toml in the project's Castro folder, or committed as .castro/runs.toml where the team
// agrees; both are read, and the private file's entries win by name. A mistake in either is named, and the rest used.
//
//   [runs.api]                       a run configuration of its own
//   command = "dotnet run --project src/Api"
//   cwd = "src/Api"                  relative to the checkout
//   env = { ASPNETCORE_ENVIRONMENT = "Development" }
//   ready = "Now listening on"       a log line's pattern, or { log = "..." }, { port = 5000 } or { url = "..." }
//   after = ["compose:db"]           the runs it waits for
//
//   [runs."dotnet:Api/https"]        adds to a discovered one: ready, after and env
//   after = ["compose:db"]
//
//   [runs."dotnet:App/android"]      a phone app's run also takes the device it runs on, by its id or name
//   device = "Pixel_7_API_35
//
//   [groups.web]
//   runs = ["compose:db", "dotnet:Api/https", "npm:web/dev"]
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parse, TomlError } from "smol-toml";
import type { Readiness } from "./configuration.ts";

export const RUN_FILE_NAME = "runs.toml";

/** What the run file says of one run configuration, its own or a discovered one. */
export interface RunEntry {
	name: string;
	/** The file it is in, as the agent reads it. */
	file: string;
	command?: string;
	cwd?: string;
	env: Record<string, string>;
	ready?: Readiness;
	after?: string[];
	/** The emulator, simulator or phone a phone app's run runs on, by its id or name. */
	device?: string;
}

export interface GroupEntry {
	name: string;
	file: string;
	runs: string[];
}

export interface RunFile {
	runs: RunEntry[];
	groups: GroupEntry[];
	problems: string[];
}

/** The run file's two places: private in the project's Castro folder, and committed in the checkout. */
export function runFilePaths(projectDir: string, root: string): { private: string; committed: string } {
	return { private: join(projectDir, RUN_FILE_NAME), committed: join(root, ".castro", RUN_FILE_NAME) };
}

/** Both run files, the committed one's entries replaced by the private one's of the same name. */
export function readRunFiles(paths: { private: string; committed: string }, root: string): RunFile {
	const committed = readRunFile(paths.committed, ".castro/runs.toml", root);
	const own = readRunFile(paths.private, paths.private, root);
	const runs = new Map(committed.runs.map((entry) => [entry.name, entry]));
	for (const entry of own.runs) runs.set(entry.name, entry);
	const groups = new Map(committed.groups.map((entry) => [entry.name, entry]));
	for (const entry of own.groups) groups.set(entry.name, entry);
	return { runs: [...runs.values()], groups: [...groups.values()], problems: [...committed.problems, ...own.problems] };
}

/** One run file, or none if it does not exist. */
export function readRunFile(path: string, shownAs: string, root: string): RunFile {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return { runs: [], groups: [], problems: [] };
	}
	let parsed: Record<string, unknown>;
	try {
		parsed = parse(text) as Record<string, unknown>;
	} catch (error) {
		const where = error instanceof TomlError ? ` at line ${error.line}` : "";
		const message = (error as Error).message.split("\n")[0];
		return { runs: [], groups: [], problems: [`${shownAs} could not be read${where}: ${message}`] };
	}
	return runFileOf(parsed, shownAs, root);
}

/** The entries of a parsed run file, each mistake named with where it is, and the entries without one used. */
export function runFileOf(parsed: Record<string, unknown>, file: string, root: string): RunFile {
	const problems: string[] = [];
	const runs: RunEntry[] = [];
	const groups: GroupEntry[] = [];
	for (const key of Object.keys(parsed)) {
		if (key !== "runs" && key !== "groups") problems.push(`${file}: [${key}] is not a table the run file has`);
		else if (!isTable(parsed[key])) problems.push(`${file}: ${key} is not a table`);
	}
	for (const [name, value] of Object.entries(table(parsed.runs))) {
		const problem = (what: string) => problems.push(`${file}: [runs.${tomlKey(name)}] ${what}`);
		if (!isTable(value)) {
			problem("is not a table");
			continue;
		}
		const entry = runEntry(name, value, file, root, problem);
		if (entry) runs.push(entry);
	}
	for (const [name, value] of Object.entries(table(parsed.groups))) {
		const problem = (what: string) => problems.push(`${file}: [groups.${tomlKey(name)}] ${what}`);
		if (!isTable(value) || !isStrings(value.runs) || value.runs.length === 0) {
			problem("needs runs, a list of run configurations' names");
			continue;
		}
		const unknown = Object.keys(value).filter((key) => key !== "runs");
		if (unknown.length > 0) problem(`has ${unknown.join(", ")}, which a group does not take`);
		groups.push({ name, file, runs: value.runs });
	}
	return { runs, groups, problems };
}

const RUN_KEYS = new Set(["command", "cwd", "env", "ready", "after", "device"]);

function runEntry(
	name: string,
	value: Record<string, unknown>,
	file: string,
	root: string,
	problem: (what: string) => void,
): RunEntry | undefined {
	const unknown = Object.keys(value).filter((key) => !RUN_KEYS.has(key));
	if (unknown.length > 0) problem(`has ${unknown.join(", ")}, which a run does not take`);
	const entry: RunEntry = { name, file, env: {} };
	if (value.command !== undefined) {
		if (typeof value.command !== "string" || !value.command.trim())
			return void problem("command is not a command line");
		entry.command = value.command;
	}
	if (value.cwd !== undefined) {
		if (typeof value.cwd !== "string") return void problem("cwd is not a folder");
		entry.cwd = isAbsolute(value.cwd) ? value.cwd : join(root, value.cwd);
	}
	if (value.env !== undefined) {
		if (!isTable(value.env)) return void problem("env is not a table of variables");
		for (const [variable, setting] of Object.entries(value.env)) {
			if (typeof setting === "string" || typeof setting === "number" || typeof setting === "boolean") {
				entry.env[variable] = String(setting);
			} else {
				problem(`env.${variable} is not a string`);
			}
		}
	}
	if (value.ready !== undefined) {
		const ready = readiness(value.ready);
		if (!ready) {
			return void problem("ready is not a log line's pattern, or a table with log, port or url");
		}
		entry.ready = ready;
	}
	if (value.after !== undefined) {
		if (!isStrings(value.after)) return void problem("after is not a list of run configurations' names");
		entry.after = value.after;
	}
	if (value.device !== undefined) {
		if (typeof value.device !== "string" || !value.device.trim())
			return void problem("device is not a device's id or name");
		entry.device = value.device.trim();
	}
	return entry;
}

function readiness(value: unknown): Readiness | undefined {
	if (typeof value === "string" && validPattern(value)) return { log: value };
	if (!isTable(value)) return undefined;
	const keys = Object.keys(value);
	if (keys.length !== 1) return undefined;
	if (typeof value.log === "string" && validPattern(value.log)) return { log: value.log };
	if (typeof value.port === "number" && Number.isInteger(value.port) && value.port > 0 && value.port < 65536) {
		return { port: value.port };
	}
	if (typeof value.url === "string" && /^https?:\/\//.test(value.url)) return { url: value.url };
	return undefined;
}

function validPattern(pattern: string): boolean {
	try {
		new RegExp(pattern);
		return pattern.length > 0;
	} catch {
		return false;
	}
}

function table(value: unknown): Record<string, unknown> {
	return isTable(value) ? value : {};
}

function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function isStrings(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** A name as a TOML key, quoted when it has more than letters, digits, - and _. */
function tomlKey(name: string): string {
	return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

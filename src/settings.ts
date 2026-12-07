// Castro's settings, ~/.castro/config.toml (the spec's "Storage"): only what you change from Castro's defaults. Castro
// writes the file with only comments, naming each setting and its default, when it is missing; each session reads it
// as it starts, and a key Castro does not know, or a value of the wrong kind, is named in a warning and keeps that
// setting's default, so a mistake never stops an agent.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse, TomlError } from "smol-toml";
import { writeFileAtomically } from "./atomic-write.ts";

export interface HandoffSettings {
	/** Whether Castro hands off on its own: as a run ends past the threshold, and before an idle session's cache expires. */
	automatic: boolean;
	/** Tokens of context past which a run's end hands off. */
	threshold: number;
	/** Tokens past which an idle session hands off before its prompt cache expires. */
	idleThreshold: number;
}

export interface HistorySettings {
	/** How many months of sessions the history index keeps, by when each was last active. */
	indexMonths: number;
	/** How many months session files are kept, by when each was last active; older ones are deleted. Never, when unset. */
	deleteSessionsAfterMonths?: number;
}

export interface Settings {
	handoff: HandoffSettings;
	history: HistorySettings;
}

export const DEFAULT_SETTINGS: Settings = {
	handoff: { automatic: true, threshold: 300_000, idleThreshold: 100_000 },
	history: { indexMonths: 12 },
};

/** The least a threshold may be, which catches one written in thousands, as 300 for 300k, that would hand off every run. */
export const LEAST_THRESHOLD = 10_000;

export function settingsFile(home: string = homedir()): string {
	return join(home, ".castro", "config.toml");
}

/** The file Castro writes when there is none: only comments, naming each setting and its default. */
export function settingsTemplate(): string {
	const { automatic, threshold, idleThreshold } = DEFAULT_SETTINGS.handoff;
	const number = (value: number) => value.toLocaleString("en-US").replaceAll(",", "_");
	return [
		"# Castro's settings: only what you change from Castro's defaults. Each session reads them as it starts.",
		"# Uncomment a setting to change it.",
		"",
		"[handoff]",
		"# Whether Castro hands off on its own: as a run ends past the threshold, and before an idle session's prompt",
		"# cache expires. /handoff works either way.",
		`# automatic = ${automatic}`,
		"# Tokens of context past which a run's end hands off.",
		`# threshold = ${number(threshold)}`,
		"# Tokens past which an idle session hands off before its prompt cache expires.",
		`# idle-threshold = ${number(idleThreshold)}`,
		"",
		"[history]",
		"# How many months of sessions the history index keeps, by when each was last active; older ones are dropped from",
		"# it, and indexed again from their files if you raise this.",
		`# index-months = ${DEFAULT_SETTINGS.history.indexMonths}`,
		"# How many months session files are kept, by when each was last active. Unset, Castro never deletes them; set, it",
		"# deletes older ones with their handoffs, but never an open session's.",
		"# delete-sessions-after-months = 24",
		"",
	].join("\n");
}

/** Writes the commented file when there is none; never throws, as a session goes on with the defaults. */
export function ensureSettingsFile(home: string = homedir()): void {
	const file = settingsFile(home);
	try {
		if (!existsSync(file)) writeFileAtomically(file, settingsTemplate());
	} catch {}
}

export interface ReadSettings {
	settings: Settings;
	/** What is wrong in the file, each naming where, for a warning. */
	problems: string[];
}

/** Your settings over Castro's defaults; a file that is missing holds no changes. */
export function readSettings(home: string = homedir()): ReadSettings {
	let text: string;
	try {
		text = readFileSync(settingsFile(home), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { settings: DEFAULT_SETTINGS, problems: [] };
		return { settings: DEFAULT_SETTINGS, problems: [`cannot be read: ${(error as Error).message}`] };
	}
	return parseSettings(text);
}

function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

export function parseSettings(text: string): ReadSettings {
	let document: Record<string, unknown>;
	try {
		document = parse(text);
	} catch (error) {
		if (error instanceof TomlError) {
			const problem = `line ${error.line}, column ${error.column}: ${error.message.split("\n")[0]}`;
			return { settings: DEFAULT_SETTINGS, problems: [`${problem}; Castro uses its defaults`] };
		}
		throw error;
	}
	const problems: string[] = [];
	const handoff = { ...DEFAULT_SETTINGS.handoff };
	const history: HistorySettings = { ...DEFAULT_SETTINGS.history };
	for (const [name, value] of Object.entries(document)) {
		if (name !== "handoff" && name !== "history") {
			problems.push(`${name} is not a setting Castro knows`);
			continue;
		}
		if (!isTable(value)) {
			problems.push(`${name} should be a table, [${name}]`);
			continue;
		}
		for (const [key, setting] of Object.entries(value)) {
			const problem = name === "handoff" ? readHandoff(handoff, key, setting) : readHistory(history, key, setting);
			if (problem) problems.push(`${name}.${key} ${problem}`);
		}
	}
	return { settings: { handoff, history }, problems: problems.map((problem) => `${problem}; it keeps its default`) };
}

function wholeNumber(setting: unknown): number | undefined {
	const value = typeof setting === "bigint" ? Number(setting) : setting;
	return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** Reads one of the handoff's settings; says what is wrong with it, if anything. */
function readHandoff(handoff: HandoffSettings, key: string, setting: unknown): string | undefined {
	switch (key) {
		case "automatic":
			if (typeof setting !== "boolean") return "should be true or false";
			handoff.automatic = setting;
			return undefined;
		case "threshold":
		case "idle-threshold": {
			const tokens = wholeNumber(setting);
			if (tokens === undefined) return "should be a whole number of tokens, as 300_000";
			if (tokens < LEAST_THRESHOLD) return `= ${tokens} is below the least, ${LEAST_THRESHOLD} tokens`;
			if (key === "threshold") handoff.threshold = tokens;
			else handoff.idleThreshold = tokens;
			return undefined;
		}
		default:
			return "is not a setting Castro knows";
	}
}

/** Reads one of the history's settings; says what is wrong with it, if anything. */
function readHistory(history: HistorySettings, key: string, setting: unknown): string | undefined {
	switch (key) {
		case "index-months":
		case "delete-sessions-after-months": {
			const months = wholeNumber(setting);
			if (months === undefined || months < 1) return "should be a whole number of months, 1 or more";
			if (key === "index-months") history.indexMonths = months;
			else history.deleteSessionsAfterMonths = months;
			return undefined;
		}
		default:
			return "is not a setting Castro knows";
	}
}

// What a session did, read from its entries without a model (the spec's "Who writes memory" and "Tasks and sessions"):
// the files it changed, the commands it ran and how each ended, its commits and pull requests, its title, the line the
// agent keeps for briefings, and its tasks. One reader serves the session index, which reads session files as they
// grow, and handoffs and compaction, which read the live session. Its state is plain JSON and every list in it is
// capped, so a scan picks up where the last one stopped, and nothing grows with a session's length.
import { isAbsolute, relative, sep } from "node:path";
import { trailingLocationLine } from "../agent/location-line.ts";
import { oneLine } from "../agent/session-state.ts";
import {
	BACKGROUND_MESSAGE,
	BACKGROUND_MOVED,
	BACKGROUND_STARTED,
	type BackgroundEndDetails,
	RUN_MESSAGE,
	TASK_ENTRY,
} from "./entries.ts";

const MAX_TITLE = 80;
/** A session's line for briefings, cut to one short line. */
export const MAX_LINE = 100;
const MAX_COMMAND = 200;
const MAX_FILES = 50;
const MAX_COMMANDS = 8;
const MAX_COMMITS = 10;
const MAX_PULL_REQUESTS = 5;
const MAX_PENDING = 32;

export interface CommandFact {
	command: string;
	/** Its exit code, when it ended with one. */
	exit?: number;
	failed: boolean;
}

export interface SessionFacts {
	/** Files the agent edited or wrote, the latest last, the last MAX_FILES of them. */
	files: string[];
	/** How many files it changed in all, about, as those past the kept ones may be counted again. */
	fileCount: number;
	/** The last MAX_COMMANDS commands run, the agent's and yours, with how each ended. */
	commands: CommandFact[];
	commandCount: number;
	failedCount: number;
	/** Commits made, as "abc1234 Subject", the latest last. */
	commits: string[];
	/** Pull requests opened, by their URLs. */
	pullRequests: string[];
}

export interface SessionDigest {
	id?: string;
	cwd?: string;
	/** The session file this one carries on from, or was forked from. */
	parent?: string;
	started?: number;
	/** When its latest entry was written. */
	active?: number;
	/** The name you gave it. */
	name?: string;
	/** Its first prompt's first line. */
	prompt?: string;
	/** The line the agent keeps for briefings. */
	line?: string;
	/** Its tasks, by their ids. */
	tasks: string[];
	facts: SessionFacts;
	/** The agent's commands whose results are still to come, by tool call id. */
	pending: Record<string, string>;
}

export function emptyFacts(): SessionFacts {
	return { files: [], fileCount: 0, commands: [], commandCount: 0, failedCount: 0, commits: [], pullRequests: [] };
}

export function emptyDigest(): SessionDigest {
	return { tasks: [], facts: emptyFacts(), pending: {} };
}

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string | undefined {
	return typeof value === "string" && value ? value : undefined;
}

export function timeOf(value: unknown): number | undefined {
	if (typeof value === "number") return value;
	if (typeof value !== "string") return undefined;
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? undefined : parsed;
}

/** The text of a message's content, its text parts joined. */
export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part) => (isObject(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []))
		.join("\n");
}

/** A prompt as a title: its first line, without the location line Castro added. */
export function promptTitle(text: string): string | undefined {
	const location = trailingLocationLine(text);
	const prompt = location ? text.slice(0, text.lastIndexOf(location)) : text;
	return oneLine(prompt, MAX_TITLE) || undefined;
}

/** A tool call's arguments, which some providers keep as a JSON string. */
export function argumentsOf(call: Json): Json {
	const args = call.arguments;
	if (isObject(args)) return args;
	if (typeof args !== "string") return {};
	try {
		const parsed: unknown = JSON.parse(args);
		return isObject(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

function addFile(facts: SessionFacts, path: string): void {
	const at = facts.files.indexOf(path);
	if (at !== -1) facts.files.splice(at, 1);
	else facts.fileCount++;
	facts.files.push(path);
	if (facts.files.length > MAX_FILES) facts.files.shift();
}

function pushCapped(list: string[], item: string, max: number): void {
	if (list.includes(item)) return;
	list.push(item);
	if (list.length > max) list.shift();
}

const COMMIT_COMMAND = /\bgit\b[^|;&\n]*\bcommit\b/;
const COMMIT_LINE = /^\[[^\]\n]*?\b([0-9a-f]{7,40})\] (.+)$/gm;
const PULL_REQUEST_COMMAND = /\bgh\s+pr\s+create\b/;
const PULL_REQUEST_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

/** Records a command that ended, with the commits and pull request its output shows it made. */
function addCommand(
	facts: SessionFacts,
	command: string,
	exit: number | undefined,
	failed: boolean,
	output: string,
): void {
	facts.commands.push({ command: oneLine(command, MAX_COMMAND), ...(exit === undefined ? {} : { exit }), failed });
	if (facts.commands.length > MAX_COMMANDS) facts.commands.shift();
	facts.commandCount++;
	if (failed) facts.failedCount++;
	if (failed) return;
	if (COMMIT_COMMAND.test(command)) {
		for (const match of output.matchAll(COMMIT_LINE)) {
			pushCapped(facts.commits, oneLine(`${match[1]?.slice(0, 7)} ${match[2]}`, MAX_COMMAND), MAX_COMMITS);
		}
	}
	if (PULL_REQUEST_COMMAND.test(command)) {
		for (const match of output.matchAll(PULL_REQUEST_URL)) pushCapped(facts.pullRequests, match[0], MAX_PULL_REQUESTS);
	}
}

function readAssistant(digest: SessionDigest, message: Json): void {
	if (!Array.isArray(message.content)) return;
	for (const part of message.content) {
		if (!isObject(part) || part.type !== "toolCall") continue;
		const args = argumentsOf(part);
		switch (part.name) {
			case "edit":
			case "write": {
				const path = stringOf(args.path);
				if (path) addFile(digest.facts, path);
				break;
			}
			case "bash": {
				const command = stringOf(args.command);
				const id = stringOf(part.id);
				// A command run in the background ends later, as its end message says.
				if (!command || !id || args.run_in_background === true) break;
				digest.pending[id] = command;
				const ids = Object.keys(digest.pending);
				if (ids.length > MAX_PENDING) delete digest.pending[ids[0] as string];
				break;
			}
			case "task": {
				const line = stringOf(args.line);
				if (line) digest.line = oneLine(line, MAX_LINE);
				break;
			}
		}
	}
}

function readToolResult(digest: SessionDigest, message: Json): void {
	const id = stringOf(message.toolCallId);
	const command = id ? digest.pending[id] : undefined;
	if (!id || command === undefined) return;
	delete digest.pending[id];
	const output = textOf(message.content);
	if (output.startsWith(BACKGROUND_STARTED) || output.startsWith(BACKGROUND_MOVED)) return;
	const structured = isObject(message.structuredContent) ? message.structuredContent : {};
	const stated = /Command exited with code (\d+)\s*$/.exec(output)?.[1];
	const exit =
		typeof structured.exit_code === "number"
			? structured.exit_code
			: stated !== undefined
				? Number(stated)
				: message.isError === true
					? undefined
					: 0;
	addCommand(digest.facts, command, exit, message.isError === true || (exit !== undefined && exit !== 0), output);
}

function readMessage(digest: SessionDigest, message: unknown): void {
	if (!isObject(message)) return;
	switch (message.role) {
		case "user":
			digest.prompt ??= promptTitle(textOf(message.content));
			return;
		case "assistant":
			readAssistant(digest, message);
			return;
		case "toolResult":
			readToolResult(digest, message);
			return;
		case "bashExecution": {
			const command = stringOf(message.command);
			if (!command) return;
			const exit = typeof message.exitCode === "number" ? message.exitCode : undefined;
			const failed = message.cancelled === true || exit === undefined || exit !== 0;
			addCommand(digest.facts, command, exit, failed, typeof message.output === "string" ? message.output : "");
			return;
		}
	}
}

function readBackgroundEnd(digest: SessionDigest, details: unknown): void {
	if (!isObject(details)) return;
	const { command, said, state, tail } = details as Partial<BackgroundEndDetails>;
	if (typeof command !== "string" || typeof said !== "string") return;
	const code = /^exited with code (\d+)/.exec(said)?.[1];
	const exit = code === undefined ? undefined : Number(code);
	const failed = state !== "exited" || exit !== 0;
	addCommand(digest.facts, command, exit, failed, typeof tail === "string" ? tail : "");
}

/** Reads one entry of a session into its digest. Entries Castro does not know of change nothing. */
export function readEntry(digest: SessionDigest, entry: unknown): void {
	if (!isObject(entry)) return;
	const time = timeOf(entry.timestamp);
	if (time !== undefined && time > (digest.active ?? 0)) digest.active = time;
	switch (entry.type) {
		case "session":
			digest.id = stringOf(entry.id);
			digest.cwd = stringOf(entry.cwd);
			digest.parent = stringOf(entry.parentSession);
			digest.started = time;
			return;
		case "session_info": {
			const name = stringOf(entry.name);
			if (name) digest.name = oneLine(name, MAX_TITLE);
			else delete digest.name;
			return;
		}
		case "custom":
			if (entry.customType === TASK_ENTRY && isObject(entry.data)) {
				const id = stringOf(entry.data.id);
				if (id && !digest.tasks.includes(id)) digest.tasks.push(id);
			}
			return;
		case "custom_message":
			if (entry.customType === BACKGROUND_MESSAGE || entry.customType === RUN_MESSAGE)
				readBackgroundEnd(digest, entry.details);
			return;
		case "message":
			readMessage(digest, entry.message);
			return;
	}
}

/** The digest of a whole session, from its entries. */
export function digestOf(entries: Iterable<unknown>): SessionDigest {
	const digest = emptyDigest();
	for (const entry of entries) readEntry(digest, entry);
	return digest;
}

export function titleOf(digest: Pick<SessionDigest, "name" | "prompt">): string | undefined {
	return digest.name ?? digest.prompt;
}

/** Whether a session did something a briefing should name: a line of the agent's, or files, commits or pull requests. */
export function didSomething(digest: Pick<SessionDigest, "line" | "facts">): boolean {
	const { facts } = digest;
	return !!digest.line || facts.fileCount > 0 || facts.commits.length > 0 || facts.pullRequests.length > 0;
}

function count(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

function pullRequestNumber(url: string): string {
	return `#${url.slice(url.lastIndexOf("/") + 1)}`;
}

/** A session's line: the agent's, or one Castro builds from its title and what it did. */
export function sessionLine(digest: Pick<SessionDigest, "line" | "facts" | "name" | "prompt">): string {
	if (digest.line) return digest.line;
	const { facts } = digest;
	const did = [
		facts.fileCount > 0 ? count(facts.fileCount, "file", "files") : "",
		facts.commits.length > 0 ? count(facts.commits.length, "commit", "commits") : "",
		...facts.pullRequests.map((url) => `PR ${pullRequestNumber(url)}`),
	].filter(Boolean);
	const title = titleOf(digest) ?? "A session";
	return oneLine(did.length > 0 ? `${title} (${did.join(", ")})` : title, MAX_LINE);
}

function shortPath(path: string, cwd: string | undefined): string {
	if (!cwd || !isAbsolute(path)) return path;
	const inside = relative(cwd, path);
	return inside && !inside.startsWith(`..${sep}`) && inside !== ".." ? inside : path;
}

/** How a command ended, in a few words. */
function ending(command: CommandFact): string {
	if (command.exit !== undefined) return `exit ${command.exit}`;
	return command.failed ? "failed" : "ended";
}

/** At most how many of each kind of fact a handoff or a compaction shows. */
const SHOWN = { files: 10, commits: 5, commands: 6 };

/** The facts as a few lines of Markdown, the latest and largest few of each kind, for a handoff or a compaction. */
export function factsText(facts: SessionFacts, cwd?: string): string {
	const lines: string[] = [];
	if (facts.fileCount > 0) {
		const shown = facts.files.slice(-SHOWN.files).reverse();
		const more = facts.fileCount - shown.length;
		const list = shown.map((path) => shortPath(path, cwd)).join(", ");
		lines.push(`- Files changed (${facts.fileCount}): ${list}${more > 0 ? `, and ${more} more` : ""}`);
	}
	if (facts.commits.length > 0) lines.push(`- Commits: ${facts.commits.slice(-SHOWN.commits).join("; ")}`);
	if (facts.pullRequests.length > 0) lines.push(`- Pull requests: ${facts.pullRequests.join(", ")}`);
	if (facts.commandCount > 0) {
		const shown = facts.commands.slice(-SHOWN.commands);
		const failed = facts.failedCount > 0 ? `, ${facts.failedCount} failed` : "";
		const list = shown.map((command) => `\`${command.command}\` (${ending(command)})`).join("; ");
		lines.push(`- Commands (${facts.commandCount} run${failed}), the last ${shown.length}: ${list}`);
	}
	return lines.join("\n");
}

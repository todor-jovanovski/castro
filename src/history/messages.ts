// What of a session's entries its history searches and shows (the spec's "Session history"): your messages, the agent's
// text, the names and short arguments of its tool calls, as commands, paths and queries, and the start and end of each
// tool's output, but not read's, which is the repository's own content, nor thinking. One reader gives the words the
// history index keeps, the snippets a search shows and the messages a reading of a session shows, so they never disagree.
// It imports nothing of pi's, as the scan runs it on a worker thread.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { trailingLocationLine } from "../agent/location-line.ts";
import {
	BACKGROUND_MESSAGE,
	type BackgroundEndDetails,
	DEBUG_MESSAGE,
	HANDOFF_MESSAGE,
	RUN_MESSAGE,
} from "./entries.ts";
import { argumentsOf, isObject, type Json, textOf, timeOf } from "./session-facts.ts";

/** Tools whose output is not searched: read's is the repository's own content, and history's other sessions' words. */
export const UNSEARCHED_OUTPUT: ReadonlySet<string> = new Set(["read", "history"]);
/** How much of a tool's output is kept from its start and from its end, where commands say what went wrong. */
const OUTPUT_END = 1000;
/** How much of a message is kept from its start and from its end, past which a pasted log is cut in the middle. */
const MESSAGE_END = 8000;
/** The longest argument of a tool call kept: commands, paths and queries, but not a file's content. */
const SHORT_ARGUMENT = 300;

export type MessageKind = "you" | "agent" | "call" | "output" | "shell" | "handoff" | "background" | "run" | "debug";

export interface HistoryMessage {
	/** The id of the entry it is from, which the messages of one entry share. */
	entry?: string;
	kind: MessageKind;
	text: string;
	time?: number;
	/** A tool's output that was an error, or a command that failed. */
	failed?: boolean;
}

/** Text trimmed to its start and end, so long each, with a mark where its middle was. */
export function ends(text: string, keep: number): string {
	const trimmed = text.trim();
	if (trimmed.length <= keep * 2 + 20) return trimmed;
	return `${trimmed.slice(0, keep)} … ${trimmed.slice(-keep)}`;
}

/** A tool call's short string arguments, in the order given, as its command, path or query. */
function shortArguments(args: Json): string[] {
	const values: string[] = [];
	for (const value of Object.values(args)) {
		for (const item of Array.isArray(value) ? value : [value]) {
			if (typeof item === "string" && item.trim() && item.length <= SHORT_ARGUMENT) values.push(item.trim());
		}
	}
	return values;
}

/** Your message's text, without the location line Castro added. */
function yourText(content: unknown): string {
	const text = textOf(content);
	const location = trailingLocationLine(text);
	return ends(location ? text.slice(0, text.lastIndexOf(location)) : text, MESSAGE_END);
}

function assistantMessages(content: unknown, base: Pick<HistoryMessage, "entry" | "time">): HistoryMessage[] {
	if (!Array.isArray(content)) return [];
	const messages: HistoryMessage[] = [];
	for (const part of content) {
		if (!isObject(part)) continue;
		if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
			messages.push({ ...base, kind: "agent", text: ends(part.text, MESSAGE_END) });
		} else if (part.type === "toolCall" && typeof part.name === "string") {
			const args = shortArguments(argumentsOf(part));
			messages.push({ ...base, kind: "call", text: args.length > 0 ? `${part.name}: ${args.join(" · ")}` : part.name });
		}
	}
	return messages;
}

function fromMessage(message: unknown, base: Pick<HistoryMessage, "entry" | "time">): HistoryMessage[] {
	if (!isObject(message)) return [];
	switch (message.role) {
		case "user": {
			const text = yourText(message.content);
			return text ? [{ ...base, kind: "you", text }] : [];
		}
		case "assistant":
			return assistantMessages(message.content, base);
		case "toolResult": {
			if (typeof message.toolName === "string" && UNSEARCHED_OUTPUT.has(message.toolName)) return [];
			const text = ends(textOf(message.content), OUTPUT_END);
			if (!text) return [];
			return [{ ...base, kind: "output", text, ...(message.isError === true ? { failed: true } : {}) }];
		}
		case "bashExecution": {
			if (typeof message.command !== "string" || !message.command.trim()) return [];
			const output = typeof message.output === "string" ? ends(message.output, OUTPUT_END) : "";
			const failed = message.cancelled === true || message.exitCode !== 0;
			return [
				{
					...base,
					kind: "shell",
					text: output ? `${message.command.trim()}\n${output}` : message.command.trim(),
					...(failed ? { failed } : {}),
				},
			];
		}
	}
	return [];
}

function endMessage(
	details: unknown,
	base: Pick<HistoryMessage, "entry" | "time">,
	kind: "background" | "run",
): HistoryMessage[] {
	if (!isObject(details)) return [];
	const { command, said, state, tail } = details as Partial<BackgroundEndDetails>;
	if (typeof command !== "string" || typeof said !== "string") return [];
	const output = typeof tail === "string" ? ends(tail, OUTPUT_END) : "";
	const failed = state !== "exited" || /^exited with code (\d+)/.exec(said)?.[1] !== "0";
	return [
		{
			...base,
			kind,
			text: `${command} ${said}${output ? `\n${output}` : ""}`,
			...(failed ? { failed } : {}),
		},
	];
}

/** What one entry of a session holds that its history searches and shows; most entries give one message, or none. */
export function messagesOf(entry: unknown): HistoryMessage[] {
	if (!isObject(entry)) return [];
	const base = {
		...(typeof entry.id === "string" ? { entry: entry.id } : {}),
		...(timeOf(entry.timestamp) === undefined ? {} : { time: timeOf(entry.timestamp) }),
	};
	if (entry.type === "message") return fromMessage(entry.message, base);
	if (entry.type !== "custom_message") return [];
	if (entry.customType === HANDOFF_MESSAGE) {
		const text = ends(textOf(entry.content), MESSAGE_END);
		return text ? [{ ...base, kind: "handoff", text }] : [];
	}
	if (entry.customType === BACKGROUND_MESSAGE) return endMessage(entry.details, base, "background");
	if (entry.customType === RUN_MESSAGE) return endMessage(entry.details, base, "run");
	if (entry.customType === DEBUG_MESSAGE) {
		const text = ends(textOf(entry.content), OUTPUT_END);
		return text ? [{ ...base, kind: "debug", text }] : [];
	}
	return [];
}

/** The words of an entry the history index keeps, or nothing. */
export function searchableText(entry: unknown): string {
	return messagesOf(entry)
		.map((message) => message.text)
		.join("\n");
}

/** Every message of a session file, in the order they were written; a line that is not whole JSON is passed over. */
export async function readMessages(file: string): Promise<HistoryMessage[]> {
	const messages: HistoryMessage[] = [];
	const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
	for await (const line of lines) {
		if (!line) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		messages.push(...messagesOf(entry));
	}
	return messages;
}

/** How a message reads for the agent, its kind first. */
export function messageLine(message: HistoryMessage, keep: number): string {
	const failed = message.failed ? " (failed)" : "";
	const text = ends(message.text, keep);
	switch (message.kind) {
		case "you":
			return `User: ${text}`;
		case "agent":
			return `Agent: ${text}`;
		case "call":
			return `→ ${text}`;
		case "output":
			return `←${failed} ${text}`;
		case "shell":
			return `User ran${failed}: ${text}`;
		case "handoff":
			return `Handoff: ${text}`;
		case "background":
			return `Background command${failed}: ${text}`;
		case "run":
			return `Run${failed}: ${text}`;
		case "debug":
			return `Debugger: ${text}`;
	}
}

export interface MessagesWindow {
	messages: HistoryMessage[];
	/** The entry just before the window and just after it, from which reading goes on. */
	before?: string;
	after?: string;
}

/**
 * The messages around an entry's, within about so many characters as the agent reads them: a third before, the rest
 * after, as what follows a match says how it went. Undefined when the session has no such entry.
 */
export function messagesAround(
	messages: readonly HistoryMessage[],
	entry: string,
	budget: number,
	keep: number,
): MessagesWindow | undefined {
	const at = messages.findIndex((message) => message.entry === entry);
	if (at === -1) return undefined;
	const size = (message: HistoryMessage | undefined) => (message ? messageLine(message, keep).length + 1 : 0);
	let start = at;
	let end = at + 1;
	let used = size(messages[at]);
	while (start > 0 && used + size(messages[start - 1]) <= budget / 3) used += size(messages[--start]);
	while (end < messages.length && used + size(messages[end]) <= budget) used += size(messages[end++]);
	while (start > 0 && used + size(messages[start - 1]) <= budget) used += size(messages[--start]);
	const before = messages
		.slice(0, start)
		.reverse()
		.find((message) => message.entry && message.entry !== messages[start]?.entry)?.entry;
	const after = messages
		.slice(end)
		.find((message) => message.entry && message.entry !== messages[end - 1]?.entry)?.entry;
	return {
		messages: messages.slice(start, end),
		...(before && start > 0 ? { before } : {}),
		...(after && end < messages.length ? { after } : {}),
	};
}

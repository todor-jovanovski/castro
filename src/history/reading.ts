// What the agent's history tool and castro history say (the spec's "Session history"): a search's matches, by session,
// each with its snippets and the entries they are in; and part of one session, its line, what it did and its handoff,
// or its last exchange when it did not hand off, or the messages around one of its entries. A reading is capped at about
// 1,500 tokens, with where to read on.
import { readFileSync } from "node:fs";
import { handoffFile } from "../handoffs/handoff-file.ts";
import { parseFrontMatter } from "../tasks/front-matter.ts";
import { listTasks } from "../tasks/tasks.ts";
import { homePath } from "../tui/home-path.ts";
import { ago, shortSessionId } from "./briefing.ts";
import { type HistoryMessage, messageLine, messagesAround, readMessages } from "./messages.ts";
import type { HistoryResults } from "./search.ts";
import { factsText, sessionLine } from "./session-facts.ts";
import type { IndexedSession } from "./session-index.ts";

/** About how many characters a reading or a search's answer takes, some 1,500 tokens. */
export const READING_CHARS = 6000;
/** How much of each message a reading keeps from its start and from its end. */
const MESSAGE_KEEP = 600;
/** At most how many matches the agent is given in all. */
export const MAX_MATCHES = 10;

export interface ReadingContext {
	now: number;
	/** A task's name, by its project and id. */
	taskName: (project: string, id: string) => string | undefined;
	/** The project's name, shown when a search covers every project. */
	projectName?: (project: string) => string;
}

/** Tasks' names by their project and id, each project's read once. */
export function taskNames(): ReadingContext["taskName"] {
	const names = new Map<string, Map<string, string>>();
	return (project, id) => {
		let tasks = names.get(project);
		if (!tasks) {
			tasks = new Map(listTasks(project).map((task) => [task.id, task.name]));
			names.set(project, tasks);
		}
		return tasks.get(id);
	};
}

function tasksOf(session: IndexedSession, context: ReadingContext): string {
	const names = session.digest.tasks.flatMap((id) => context.taskName(session.project, id) ?? []);
	return names.length > 0 ? `, ${names.length === 1 ? "task" : "tasks"} ${names.join(", ")}` : "";
}

/** A search's matches as the agent reads them: at most MAX_MATCHES, by session, the one carried on from first. */
export function resultsText(results: HistoryResults, context: ReadingContext): string {
	const { hits, sessions } = results;
	if (hits.length === 0) return "No session's messages, commands or output match those words.";
	const lines: string[] = [];
	let left = MAX_MATCHES;
	let shown = 0;
	for (const { session, matches } of hits) {
		if (left === 0) break;
		shown++;
		const project = context.projectName ? `, project ${context.projectName(session.project)}` : "";
		lines.push(
			`- Session ${shortSessionId(session.id)}, ${ago(session.latest, context.now)}${project}${tasksOf(session, context)}: ${sessionLine(session.digest)} (${session.count} ${session.count === 1 ? "match" : "matches"})`,
		);
		for (const match of matches.slice(0, left)) {
			lines.push(
				`  - entry ${match.entry ?? "?"} (${match.kind ?? "entry"}, ${ago(match.time, context.now)}): ${match.snippet}`,
			);
			left--;
		}
	}
	const more = sessions - shown;
	return [
		`Sessions whose messages, commands or output match, the latest match first${more > 0 ? `; ${more} more ${more === 1 ? "session matches" : "sessions match"}, which more words narrow` : ""}:`,
		...lines,
		"read gives a session's handoff, or the messages around an entry.",
	].join("\n");
}

/** Text cut to about so many characters, keeping two thirds from its start and one from its end, saying where the rest is. */
function cutText(text: string, max: number, rest: string): string {
	if (text.length <= max) return text;
	const head = text.slice(0, Math.floor((max * 2) / 3));
	const tail = text.slice(-Math.floor(max / 3));
	return `${head}\n\n[… ${text.length - head.length - tail.length} characters cut here; ${rest} …]\n\n${tail}`;
}

/** The session's handoff, without its header, if it handed off. */
function handoffOf(session: IndexedSession): string | undefined {
	try {
		return parseFrontMatter(readFileSync(handoffFile(session.project, session.id), "utf8")).body.trim() || undefined;
	} catch {
		return undefined;
	}
}

/** The last messages of a session within a budget, from your last message on where they fit. */
function lastMessages(messages: readonly HistoryMessage[], budget: number): HistoryMessage[] {
	const kept: HistoryMessage[] = [];
	let used = 0;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as HistoryMessage;
		const size = messageLine(message, MESSAGE_KEEP).length + 1;
		if (used + size > budget && kept.length > 0) break;
		kept.unshift(message);
		used += size;
		if (message.kind === "you") break;
	}
	return kept;
}

function heading(session: IndexedSession, context: ReadingContext): string {
	const { digest } = session;
	const started = digest.started === undefined ? "" : `, started ${ago(digest.started, context.now)}`;
	const where = digest.cwd ? ` in ${homePath(digest.cwd)}` : "";
	return `Session ${session.id}${where}${started}, last active ${ago(session.active, context.now)}${tasksOf(session, context)}.`;
}

/** A session's line, what it did, and its handoff, or its last exchange when it did not hand off. */
export async function sessionReading(session: IndexedSession, context: ReadingContext): Promise<string> {
	const parts = [heading(session, context), `Its line: ${sessionLine(session.digest)}`];
	const facts = factsText(session.digest.facts, session.digest.cwd);
	if (facts) parts.push(facts);
	const handoff = handoffOf(session);
	const messages = await readMessages(session.file);
	const room = READING_CHARS - parts.join("\n\n").length;
	if (handoff)
		parts.push(`Its handoff:\n\n${cutText(handoff, room, "read the messages around an entry for the rest")}`);
	else if (messages.length > 0) {
		const last = lastMessages(messages, room);
		parts.push(
			`It did not hand off. Its last exchange:\n${last.map((message) => messageLine(message, MESSAGE_KEEP)).join("\n")}`,
		);
	}
	const first = messages.find((message) => message.entry)?.entry;
	const end = messages.findLast((message) => message.entry)?.entry;
	if (first && end) parts.push(`Its entries run from ${first} to ${end}; read the messages around one with entry.`);
	return parts.join("\n\n");
}

/** The messages around one of a session's entries, with the entries to read on from; undefined if it has no such entry. */
export async function messagesReading(
	session: IndexedSession,
	entry: string,
	context: ReadingContext,
): Promise<string | undefined> {
	const window = messagesAround(await readMessages(session.file), entry, READING_CHARS, MESSAGE_KEEP);
	if (!window) return undefined;
	const lines = [
		`Session ${shortSessionId(session.id)}, last active ${ago(session.active, context.now)}, around entry ${entry}:`,
		...(window.before ? [`[Earlier messages: read entry ${window.before}]`] : []),
		...window.messages.map((message) => messageLine(message, MESSAGE_KEEP)),
		...(window.after ? [`[Later messages: read entry ${window.after}]`] : []),
	];
	return lines.join("\n");
}

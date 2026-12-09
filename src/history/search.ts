// Searching session history (the spec's "Session history"): the sessions whose entries match, the one with the latest
// match first, each with its latest matches and their snippets, read from the session file at the matching entry, as the
// index keeps only the words. The agent's history tool, /history and castro history all search through here.
import { closeSync, openSync, readSync } from "node:fs";
import { type MessageKind, messagesOf } from "./messages.ts";
import { type HistoryQuery, hasTerm, historyQuery, snippet } from "./query.ts";
import type { EntryPlace, SearchScope, SessionIndex, SessionMatches } from "./session-index.ts";

export interface MatchHit extends EntryPlace {
	/** The matching part of the entry, on one line, cut around the first word searched for. */
	snippet: string;
	kind?: MessageKind;
}

export interface SessionHit {
	session: SessionMatches;
	/** Its latest matches, the latest first. */
	matches: MatchHit[];
}

export interface HistoryResults {
	query: HistoryQuery;
	hits: SessionHit[];
	/** How many sessions match in all, of which hits holds the first. */
	sessions: number;
}

export interface SearchOptions extends SearchScope {
	/** A session whose matches come first, by its file, as the one a continued session carries on from. */
	first?: string;
	/** At most how many sessions, and how many matches of each. */
	sessions: number;
	matches: number;
	/** About how wide a snippet is. */
	width: number;
	/** Whether the last word also matches the words it begins, as while you type. */
	prefix?: boolean;
}

/** The entry at a place in a session file, or undefined when the file changed so that it is no longer there. */
function entryAt(fd: number, place: EntryPlace): unknown {
	const bytes = Buffer.alloc(place.length);
	const read = readSync(fd, bytes, 0, place.length, place.offset);
	try {
		const entry = JSON.parse(bytes.subarray(0, read).toString("utf8")) as { id?: unknown };
		return place.entry === undefined || entry.id === place.entry ? entry : undefined;
	} catch {
		return undefined;
	}
}

/** The matches of one session, each with the snippet of the message in it that holds a word searched for. */
function withSnippets(file: string, places: readonly EntryPlace[], query: HistoryQuery, width: number): MatchHit[] {
	let fd: number;
	try {
		fd = openSync(file, "r");
	} catch {
		return [];
	}
	try {
		return places.flatMap((place) => {
			const messages = messagesOf(entryAt(fd, place));
			const message = messages.find((each) => hasTerm(each.text, query.terms)) ?? messages[0];
			// Gone from the file since the scan, which the next one finds.
			if (!message) return [];
			return [{ ...place, snippet: snippet(message.text, query.terms, width), kind: message.kind }];
		});
	} finally {
		closeSync(fd);
	}
}

/** Searches the index for what you typed; undefined when it holds no word to search for. */
export function searchHistory(index: SessionIndex, words: string, options: SearchOptions): HistoryResults | undefined {
	const query = historyQuery(words, { prefix: options.prefix });
	if (!query) return undefined;
	const scope: SearchScope = { project: options.project, exclude: options.exclude };
	const first = options.first ? index.searchSessions(query.match, { ...scope, file: options.first }, 1) : [];
	const rest = index
		.searchSessions(query.match, scope, options.sessions)
		.filter((session) => session.file !== options.first);
	const hits = [...first, ...rest].slice(0, options.sessions).map((session) => ({
		session,
		matches: withSnippets(
			session.file,
			index.sessionMatches(query.match, session.num, options.matches),
			query,
			options.width,
		),
	}));
	return { query, hits, sessions: index.countSessions(query.match, scope) };
}

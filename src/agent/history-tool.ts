// The agent's history tool (the spec's "Session history"): it searches what the project's earlier sessions said and ran,
// in all its worktrees, or every project's, and reads part of one: its handoff and line, or the messages around a match.
// The session this one carries on from comes first, and this session is left out, as its own messages are in its context.
// Each search first indexes what the session files gained, off the agent's main thread. Its definition sits in the
// cached system prompt, so it is kept short.
import { homedir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { projectLabel } from "../editor/workspace.ts";
import {
	MAX_MATCHES,
	messagesReading,
	type ReadingContext,
	resultsText,
	sessionReading,
	taskNames,
} from "../history/reading.ts";
import { scanInBackground } from "../history/scan-in-background.ts";
import { searchHistory } from "../history/search.ts";
import { SessionIndex } from "../history/session-index.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { taskSession } from "./task-session.ts";

/** At most how many matches of one session a search gives, so it shows more than one session. */
const MATCHES_A_SESSION = 3;
/** About how wide a match's snippet is. */
const SNIPPET_WIDTH = 200;

const historyParameters = Type.Object({
	action: Type.Unsafe<"search" | "read">({ type: "string", enum: ["search", "read"] }),
	words: Type.Optional(Type.String({ description: 'search: words that must all occur; "quoted" for a phrase' })),
	all: Type.Optional(Type.Boolean({ description: "search: every project's sessions, not only this one's" })),
	session: Type.Optional(Type.String({ description: "read: the session's id, or its start" })),
	entry: Type.Optional(Type.String({ description: "read: one of its entries, as a match names it" })),
});

function text(content: string) {
	return { content: [{ type: "text" as const, text: content }], details: undefined };
}

/** Brings the history index up to date, then opens it; stopping the run stops the wait, and the scan goes on. */
async function freshIndex(signal: AbortSignal | undefined): Promise<SessionIndex> {
	const home = homedir();
	const scan = scanInBackground(home, join(castroAgentDir(home), "sessions"));
	if (signal) {
		await Promise.race([scan, new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))]);
		signal.throwIfAborted();
	} else await scan;
	return SessionIndex.open(home);
}

function readingContext(all: boolean): ReadingContext {
	return {
		now: Date.now(),
		taskName: taskNames(),
		...(all ? { projectName: projectLabel } : {}),
	};
}

export function historyTool(): ToolDefinition<typeof historyParameters> {
	return {
		name: "history",
		label: "History",
		description:
			"Session history: what this project's earlier sessions said and ran. search: the sessions whose messages, commands or tool output hold the words, the latest first, with snippets by entry. read: a session's line and handoff, or the messages around an entry.",
		promptSnippet: "Search and read what earlier sessions said and ran",
		promptGuidelines: [
			"When something seems known but is not in your context, as an earlier error, a dead end or why something was done, search session history with the history tool before working it out again; in a continued session, read the session it carries on from first.",
		],
		parameters: historyParameters,
		renderCall: (args, theme) =>
			new Text(
				`${theme.fg("toolTitle", theme.bold("history"))} ${theme.fg("accent", args.action ?? "")}${args.words ? ` ${args.words}` : ""}${args.all ? theme.fg("muted", " in every project") : ""}${args.session ? ` ${args.session}` : ""}${args.entry ? theme.fg("muted", ` at ${args.entry}`) : ""}`,
				0,
				0,
			),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const project = taskSession.project;
			if (!project) throw new Error("The session has not started");
			const index = await freshIndex(signal);
			try {
				switch (params.action) {
					case "search": {
						const words = params.words ?? "";
						const results = searchHistory(index, words, {
							...(params.all ? {} : { project }),
							exclude: ctx.sessionManager.getSessionId(),
							first: ctx.sessionManager.getHeader()?.parentSession,
							sessions: MAX_MATCHES,
							matches: MATCHES_A_SESSION,
							width: SNIPPET_WIDTH,
						});
						if (!results) throw new Error("search needs words to search for");
						return text(resultsText(results, readingContext(params.all === true)));
					}
					case "read": {
						const id = params.session?.trim();
						if (!id) throw new Error("read needs the session's id, as a search or the briefing names it");
						const found = index.sessionsById(id);
						const session = found[0];
						if (!session) throw new Error(`No session's id begins with ${id}`);
						if (found.length > 1 && session.id !== id)
							throw new Error(`More than one session's id begins with ${id}; give more of it`);
						const context = readingContext(session.project !== project);
						if (!params.entry) return text(await sessionReading(session, context));
						const messages = await messagesReading(session, params.entry, context);
						if (!messages) throw new Error(`Session ${id} has no entry ${params.entry}`);
						return text(messages);
					}
				}
			} finally {
				index.close();
			}
		},
	};
}

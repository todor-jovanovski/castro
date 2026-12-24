// Session history in the agent (the spec's "Session history"): the history tool, and /history, which searches the
// project's sessions, or every project's, as you type, and resumes the one you choose, as /resume does, or goes to it
// when another agent has it open, rather than opening it twice.
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { projectLabel } from "../editor/workspace.ts";
import { HistoryView } from "../history/history-view.ts";
import { readMessages } from "../history/messages.ts";
import { resultsText, taskNames } from "../history/reading.ts";
import { scanInBackground } from "../history/scan-in-background.ts";
import { searchHistory } from "../history/search.ts";
import { SessionIndex, type SessionMatches } from "../history/session-index.ts";
import { log } from "../log.ts";
import { goToSession } from "../sessions/actions.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import type { ActionDone } from "../tasks/task-view.ts";
import { historyTool } from "./history-tool.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";
import { taskSession } from "./task-session.ts";

/** At most how many sessions /history lists, and how many matches of each. */
const SESSIONS = 50;
const MATCHES_A_SESSION = 5;

/** What /history was given: --all, then the words to search for. */
export function historyArgs(args: string): { all: boolean; words: string } {
	const words = args.trim();
	if (words === "--all" || words.startsWith("--all ")) return { all: true, words: words.slice(5).trim() };
	return { all: false, words };
}

async function scanned(): Promise<void> {
	const home = homedir();
	await scanInBackground(home, join(castroAgentDir(home), "sessions"));
}

function search(project: string, exclude: string, words: string, all: boolean, width: number, prefix: boolean) {
	const index = SessionIndex.open();
	try {
		return searchHistory(index, words, {
			...(all ? {} : { project }),
			exclude,
			sessions: SESSIONS,
			matches: MATCHES_A_SESSION,
			width,
			prefix,
		});
	} finally {
		index.close();
	}
}

/** Resumes a session once the overlay closes, unless another agent has it open: then it goes there. */
async function resume(session: SessionMatches, after: { resume?: SessionMatches }): Promise<ActionDone> {
	const open = openSessions().find((record) => record.session.file === session.file && record.pid !== process.pid);
	if (open) {
		const went = await goToSession(open);
		return went.there ? { close: true } : { said: went.said };
	}
	after.resume = session;
	return { close: true };
}

async function showHistory(ctx: ExtensionCommandContext, project: string, words: string, all: boolean): Promise<void> {
	const exclude = ctx.sessionManager.getSessionId();
	const after: { resume?: SessionMatches } = {};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, done) =>
				rising(
					tui,
					new HistoryView({
						source: {
							ready: scanned,
							search: (typed, inAll, width) => search(project, exclude, typed, inAll, width, true),
							messages: readMessages,
							taskName: taskNames(),
							projectName: projectLabel,
						},
						resume: (session) => resume(session, after),
						project: projectLabel(project),
						words,
						all,
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						close: () => done(),
						height: () => sheetHeight(tui.terminal.rows, 16),
					}),
				),
			SHEET,
		),
	);
	if (!after.resume) return;
	log("history", `resuming the session ${after.resume.id} from /history`);
	await ctx.switchSession(after.resume.file);
}

export function historyInterface(pi: ExtensionAPI): void {
	pi.registerTool(historyTool());

	pi.registerCommand("history", {
		description: "Search what this project's sessions said and ran, and resume one; --all searches every project's",
		handler: async (args, ctx) => {
			const project = taskSession.project;
			if (!project) return;
			const { all, words } = historyArgs(args);
			if (ctx.mode === "tui") {
				await showHistory(ctx, project, words, all);
				return;
			}
			if (!words) {
				ctx.ui.notify("/history needs words to search for", "info");
				return;
			}
			await scanned();
			const results = search(project, ctx.sessionManager.getSessionId(), words, all, 200, false);
			ctx.ui.notify(
				results
					? resultsText(results, {
							now: Date.now(),
							taskName: taskNames(),
							...(all ? { projectName: projectLabel } : {}),
						})
					: "/history needs words to search for",
				"info",
			);
		},
	});
}

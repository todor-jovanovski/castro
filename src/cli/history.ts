// castro history: searches session history from any shell (the spec's "Session history"): the sessions of the project
// of the folder it runs in, in all its worktrees, or with --all every project's, imported pi sessions included, the
// latest match first, each with its line, its snippets and the command that resumes it. It first indexes what the
// session files gained, as the agent's searches do.
import { homedir } from "node:os";
import { join } from "node:path";
import { styleText } from "node:util";
import { folderOnly, projectLabel, workspaceOf } from "../editor/workspace.ts";
import { ago, shortSessionId } from "../history/briefing.ts";
import { taskNames } from "../history/reading.ts";
import { scanSessions } from "../history/scan.ts";
import { type HistoryResults, searchHistory } from "../history/search.ts";
import { sessionLine } from "../history/session-facts.ts";
import { SessionIndex } from "../history/session-index.ts";
import { readSettings } from "../settings.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { homePath } from "../tui/home-path.ts";

const USAGE = `Usage: castro history [--all] <words>
Searches what this project's sessions said and ran: your messages, the agent's text, its commands and paths, and the
start and end of each tool's output. Every word must occur; "quote" a phrase.
  --all  every project's sessions, not only this one's`;

/** At most how many sessions it prints, and how many matches of each. */
const SESSIONS = 20;
const MATCHES_A_SESSION = 3;
/** How long the index may take before it says it is indexing, as the first search reads every session. */
const INDEXING_NOTICE_MS = 500;

export async function runHistory(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(USAGE);
		return;
	}
	const all = args.includes("--all");
	const rest = args.filter((arg) => arg !== "--all");
	const unknown = rest.find((arg) => arg.startsWith("--") && arg !== "--");
	if (unknown) {
		console.error(`castro history: unknown option ${unknown}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	const words = rest.filter((arg) => arg !== "--").join(" ");
	const home = homedir();
	const project = all ? undefined : projectOf(process.cwd(), home);
	const notice = setTimeout(() => console.error("Indexing your sessions…"), INDEXING_NOTICE_MS);
	try {
		await scanSessions({
			home,
			sessionsDir: join(castroAgentDir(home), "sessions"),
			history: readSettings(home).settings.history,
		});
	} finally {
		clearTimeout(notice);
	}
	const width = Math.max(60, Math.min(200, (process.stdout.columns ?? 120) - 12));
	const index = SessionIndex.open(home);
	let results: HistoryResults | undefined;
	try {
		results = searchHistory(index, words, {
			...(project ? { project } : {}),
			sessions: SESSIONS,
			matches: MATCHES_A_SESSION,
			width,
		});
	} finally {
		index.close();
	}
	if (!results) {
		console.error(`castro history: give words to search for\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	console.log(resultLines(results, all, Date.now()).join("\n"));
}

function projectOf(cwd: string, home: string): string {
	try {
		return workspaceOf(cwd, home).projectDir;
	} catch {
		return folderOnly(cwd, home).projectDir;
	}
}

const style = (format: Parameters<typeof styleText>[0], text: string) =>
	styleText(format, text, { stream: process.stdout });

/** The command that resumes a session, with its file's path as short as the shell still reads it. */
function resumeCommand(file: string): string {
	const shown = homePath(file);
	if (/^[\w./~:@+-]+$/.test(shown)) return `castro --session ${shown}`;
	return `castro --session '${file.replaceAll("'", "'\\''")}'`;
}

export function resultLines(results: HistoryResults, all: boolean, now: number): string[] {
	if (results.hits.length === 0) return ["No session matches."];
	const taskName = taskNames();
	const lines: string[] = [];
	for (const { session, matches } of results.hits) {
		const tasks = session.digest.tasks.flatMap((id) => taskName(session.project, id) ?? []);
		const head = [
			ago(session.latest, now),
			...(all ? [projectLabel(session.project)] : []),
			...(tasks.length > 0 ? [tasks.join(", ")] : []),
			shortSessionId(session.id),
			`${session.count} ${session.count === 1 ? "match" : "matches"}`,
		];
		if (lines.length > 0) lines.push("");
		lines.push(style("bold", head.join(" · ")), `  ${sessionLine(session.digest)}`);
		for (const match of matches) lines.push(`  ${style("dim", (match.kind ?? "").padEnd(8))}${match.snippet}`);
		lines.push(style("dim", `  ${resumeCommand(session.file)}`));
	}
	const more = results.sessions - results.hits.length;
	if (more > 0)
		lines.push(
			"",
			style("dim", `${more} more ${more === 1 ? "session matches" : "sessions match"}; more words narrow the search.`),
		);
	return lines;
}

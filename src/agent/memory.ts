// The session's memory in the system prompt (the spec's "Memory" and "Tasks and sessions"): a new session's briefing,
// the index of the project's lessons, then its task's state, or that it has none yet, set as the session starts and
// fixed for it, so the prompt cache stays valid. The briefing is built from the session index, which a scan on a worker thread brings up to date first, and
// shows folded atop the transcript as an entry pi never sends to the model; a session resumed later is given the
// briefing it started with again. A continued session starts from its handoff instead.
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { projectLabel } from "../editor/workspace.ts";
import { MAX_SESSIONS, MAX_TASKS, renderBriefing } from "../history/briefing.ts";
import { BRIEFING_ENTRY, HANDOFF_MESSAGE } from "../history/entries.ts";
import { scanInBackground } from "../history/scan-in-background.ts";
import { type IndexedSession, SessionIndex } from "../history/session-index.ts";
import { log } from "../log.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { openIdeaCount } from "../tasks/ideas.ts";
import { listTasks } from "../tasks/tasks.ts";
import { lessonSession } from "./lesson-session.ts";
import { Noted } from "./look/noted.ts";
import { MEMORY_SECTION, taskSession } from "./task-session.ts";

/** How long a session's first run waits for its briefing, past which it starts without one. */
const BRIEFING_WAIT_MS = 5_000;

/** The briefing entry's data: its text, and how much it tells of, for its folded line. */
export interface BriefingData {
	text: string;
	tasks: number;
	sessions: number;
	ideas: number;
}

/** The session's briefing: decided once, as it is ready or as the first run starts, whichever comes first. */
const briefing: { decided?: string; building?: Promise<BriefingData | undefined> } = {};

const recentListeners = new Set<(sessions: readonly IndexedSession[]) => void>();

/** Calls back with the project's latest sessions once a new session knows them; returns how to stop. */
export function onRecentSessions(listener: (sessions: readonly IndexedSession[]) => void): () => void {
	recentListeners.add(listener);
	return () => recentListeners.delete(listener);
}

function recorded(entries: readonly SessionEntry[]): BriefingData | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type === "custom" && entry.customType === BRIEFING_ENTRY) return entry.data as BriefingData;
	}
	return undefined;
}

/** A new session has no conversation yet, and does not carry on from another through a handoff. */
function isNew(entries: readonly SessionEntry[]): boolean {
	return !entries.some(
		(entry) => entry.type === "message" || (entry.type === "custom_message" && entry.customType === HANDOFF_MESSAGE),
	);
}

async function buildBriefing(ctx: ExtensionContext, project: string): Promise<BriefingData | undefined> {
	const home = homedir();
	try {
		await scanInBackground(home, join(castroAgentDir(home), "sessions"));
		const index = SessionIndex.open(home);
		let sessions: ReturnType<SessionIndex["recent"]>;
		try {
			sessions = index.recent(project, { exclude: ctx.sessionManager.getSessionId(), limit: MAX_SESSIONS });
		} finally {
			index.close();
		}
		for (const listener of recentListeners) listener(sessions);
		const tasks = listTasks(project);
		const open = tasks.filter((task) => task.status === "open");
		const ideas = openIdeaCount(project);
		const text = renderBriefing({
			project: projectLabel(project),
			tasks: open,
			branch: taskSession.branch,
			sessions,
			taskNames: new Map(tasks.map((task) => [task.id, task.name])),
			ideas,
			now: Date.now(),
		});
		return { text, tasks: Math.min(open.length, MAX_TASKS), sessions: sessions.length, ideas };
	} catch (error) {
		log("history", `the briefing could not be built: ${(error as Error).message}`);
		return undefined;
	}
}

/** Fixes the session's briefing, keeping it in the session so the transcript shows it and a resume finds it. */
function decide(pi: ExtensionAPI, data: BriefingData | undefined): string {
	briefing.decided = data?.text ?? "";
	if (data?.text) pi.appendEntry<BriefingData>(BRIEFING_ENTRY, data);
	return briefing.decided;
}

/** The session's briefing, waiting a while for one being built. */
async function settledBriefing(pi: ExtensionAPI): Promise<string> {
	if (briefing.decided !== undefined) return briefing.decided;
	const building = briefing.building;
	if (!building) return decide(pi, undefined);
	const waited = new AbortController();
	const data = await Promise.race([
		building,
		sleep(BRIEFING_WAIT_MS, undefined, { signal: waited.signal }).catch(() => undefined),
	]).finally(() => waited.abort());
	if (briefing.decided !== undefined) return briefing.decided;
	if (!data) log("history", "the first run started before the briefing was ready, so it has none");
	return decide(pi, data);
}

function plural(count: number, one: string): string {
	return `${count} ${one}${count === 1 ? "" : "s"}`;
}

export function sessionMemory(pi: ExtensionAPI): void {
	pi.registerEntryRenderer<BriefingData>(BRIEFING_ENTRY, (entry, options) => {
		const data = entry.data;
		if (!data?.text) return undefined;
		const told = [
			data.tasks > 0 ? plural(data.tasks, "open task") : "",
			data.sessions > 0 ? plural(data.sessions, "recent session") : "",
			data.ideas > 0 ? plural(data.ideas, "open idea") : "",
		].filter(Boolean);
		return new Noted({
			name: "Briefing",
			says: told.join(" · "),
			text: data.text,
			isOpen: options.expanded,
			isOnLanding: true,
		});
	});

	// After the session's task is chosen (src/agent/tasks.ts), as the briefing names the task's branch first.
	pi.on("session_start", (_event, ctx) => {
		briefing.decided = undefined;
		briefing.building = undefined;
		const entries = ctx.sessionManager.getEntries();
		const kept = recorded(entries);
		const project = taskSession.project;
		if (kept || !isNew(entries) || !project) {
			briefing.decided = kept?.text ?? "";
			return;
		}
		const building = buildBriefing(ctx, project);
		briefing.building = building;
		void building.then((data) => {
			if (briefing.building === building && briefing.decided === undefined) decide(pi, data);
		});
	});

	pi.on("before_agent_start", async (event) => {
		const briefing = await settledBriefing(pi);
		event.systemPromptOptions.sections[MEMORY_SECTION] = taskSession.memory(briefing, lessonSession.index.text);
	});
}

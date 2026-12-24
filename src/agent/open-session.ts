// The agent's open session (ADR-0023): in pi's interactive mode, in herdr or any terminal, the agent publishes a
// record of its session, with its state, and takes the orchestrator's commands on a socket of its own: stop its run,
// or send it a message. The record and the socket live at module level, since pi rebuilds the extension runtime on
// /reload and when it replaces the session, and each runtime takes them over; they go when the agent quits.

import { rmSync } from "node:fs";
import type { Server } from "node:net";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { castermPlace } from "../casterm/api.ts";
import { thisBuild } from "../cli/version.ts";
import { workspaceRoot } from "../editor/workspace.ts";
import { findHerdrPane, reportTitle } from "../herdr/agent-reporting.ts";
import { promptTitle } from "../history/session-facts.ts";
import { log } from "../log.ts";
import { type SessionAnswer, type SessionCommand, serveSessionCommands } from "../sessions/commands.ts";
import {
	type OpenSessionRecord,
	openSessionPaths,
	openSessionsDir,
	removeOpenSession,
	type SessionTask,
	writeOpenSession,
} from "../sessions/open-sessions.ts";
import { ensureSocketDir } from "../socket-paths.ts";
import { pickModelInThisAgent } from "./accounts/accounts-extension.ts";
import { dismissDialog } from "./agent-tui.ts";
import { backgroundCommands } from "./background-tools.ts";
import { isOwnOverlay, promptQuestion } from "./own-overlays.ts";
import { reviewFromShortcut } from "./review.ts";
import { sessionModel } from "./routed-model.ts";
import { describeToolCall, oneLine, SessionStateTracker } from "./session-state.ts";

/** How long the agent gathers changes before it writes its record, so a burst of events costs one write. */
const WRITE_DELAY_MS = 60;
/** How long a stopped run's question has to close on its own, as one asked with the run's signal does. */
const QUESTION_CLOSE_MS = 150;
const MAX_TITLE = 80;
/** The messages that bring the agent what another agent noticed. */
export const NOTICE_MESSAGE = "castro-notice";

interface Runtime {
	pi: ExtensionAPI;
	ctx: ExtensionContext;
}

const shared: {
	record?: OpenSessionRecord;
	/** The session's project and task, kept apart from the record, which the agent publishes only interactively. */
	task: { project?: string; task?: SessionTask };
	runtime?: Runtime;
	server?: Promise<Server | undefined>;
	writeTimer?: NodeJS.Timeout;
	listeners: Set<(record: OpenSessionRecord) => void>;
	noticeListeners: Set<(from: string | undefined) => void>;
} = { task: {}, listeners: new Set(), noticeListeners: new Set() };

const home = homedir();
const tracker = new SessionStateTracker();

/** The agent's open session as it is now, while it has one. */
export function currentOpenSession(): OpenSessionRecord | undefined {
	return shared.record;
}

/** What shows for a session wherever its title does: its task's name and progress, or else its title. */
export function shownTitle(record: Pick<OpenSessionRecord, "task" | "session">): string | undefined {
	return record.task?.label ?? record.session.title;
}

/** Sets the session's project and task, which its record and herdr's title for its pane show. */
export function setSessionTask(project: string | undefined, task: SessionTask | undefined): void {
	shared.task = { project, task };
	const record = shared.record;
	if (!record) return;
	if (shownTitle({ task, session: record.session }) !== shownTitle(record))
		reportTitle(shownTitle({ task, session: record.session }));
	publish({ project, task });
}

/** Records that the agent changed a file, for the warning when a second agent changes files in its checkout. */
export function noteFileChange(at: number = Date.now()): void {
	if (shared.record) publish({ changed: at });
}

/** Calls back with the open session a notice came from, by its pid@started, when it says; returns how to stop. */
export function onNotice(listener: (from: string | undefined) => void): () => void {
	shared.noticeListeners.add(listener);
	return () => shared.noticeListeners.delete(listener);
}

/** Calls back whenever the agent's open session changes; returns how to stop. */
export function onOpenSessionChange(listener: (record: OpenSessionRecord) => void): () => void {
	shared.listeners.add(listener);
	return () => shared.listeners.delete(listener);
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part: { type?: string; text?: string }) => (part.type === "text" && part.text ? [part.text] : []))
		.join("");
}

/** The session's title: the name you gave it, or else its first prompt. */
function sessionTitle(ctx: ExtensionContext): string | undefined {
	const name = ctx.sessionManager.getSessionName();
	if (name) return oneLine(name, MAX_TITLE);
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "message" && entry.message.role === "user") {
			const title = promptTitle(textOf(entry.message.content));
			if (title) return title;
		}
	}
	return undefined;
}

function workspaceOf(cwd: string): string {
	try {
		return workspaceRoot(cwd);
	} catch {
		return cwd;
	}
}

function modelOf(pi: ExtensionAPI, ctx: ExtensionContext): OpenSessionRecord["model"] {
	const model = sessionModel(ctx);
	if (!model) return undefined;
	const thinking = model.reasoning ? pi.getThinkingLevel() : undefined;
	return { provider: model.provider, id: model.id, name: model.name, thinking };
}

function contextOf(ctx: ExtensionContext): OpenSessionRecord["context"] {
	const usage = ctx.getContextUsage();
	return usage && { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent };
}

/** Writes the record a moment later, gathering the changes until then into one write. */
function publish(changes: Partial<OpenSessionRecord>): void {
	const record = shared.record;
	if (!record) return;
	const { state, since, detail } = tracker.current;
	shared.record = { ...record, ...changes, state, since, detail, updated: Date.now() };
	for (const listener of shared.listeners) listener(shared.record);
	if (shared.writeTimer) return;
	shared.writeTimer = setTimeout(() => {
		shared.writeTimer = undefined;
		if (!shared.record) return;
		try {
			writeOpenSession(shared.record, home);
		} catch (error) {
			log("sessions", `could not write the open session's record: ${(error as Error).message}`);
		}
	}, WRITE_DELAY_MS);
	shared.writeTimer.unref();
}

function withdraw(): void {
	clearTimeout(shared.writeTimer);
	shared.writeTimer = undefined;
	if (!shared.record) return;
	shared.record = undefined;
	removeOpenSession(process.pid, home);
	void shared.server?.then((server) => server?.close());
	shared.server = undefined;
}

function quoted(question: string | undefined): string {
	return question ? ` "${question}"` : "";
}

/**
 * Stops the session's run, as Esc in its pane does. A question the run asked stays open when its tool asked it without
 * the run's signal, and holds the run until answered, so it gets Esc too, as you would give it in the pane.
 */
async function stopRun(ctx: ExtensionContext, record: OpenSessionRecord): Promise<SessionAnswer> {
	if (ctx.isIdle()) {
		if (record.state !== "waiting") return { ok: true, said: "It was not working" };
		return { ok: false, error: `It is not working, but waits for your answer to${quoted(record.detail)}; go to it` };
	}
	const question = tracker.current.state === "waiting" ? tracker.current.detail : undefined;
	ctx.abort();
	log("sessions", "stopped its run, as the orchestrator asked");
	if (tracker.current.state !== "waiting") return { ok: true, said: "Stopped its run" };
	await new Promise((resolve) => setTimeout(resolve, QUESTION_CLOSE_MS));
	if (tracker.current.state !== "waiting") return { ok: true, said: "Stopped its run" };
	if (dismissDialog()) {
		log("sessions", "dismissed the question its stopped run asked");
		return { ok: true, said: `Stopped its run and dismissed its question${quoted(question)}` };
	}
	return { ok: true, said: `Stopped its run, but its question${quoted(question)} is still open; go to it to answer` };
}

/** Stops the session's run, or sends it a message, for the orchestrator. */
async function answerCommand(command: SessionCommand): Promise<SessionAnswer> {
	const runtime = shared.runtime;
	const record = shared.record;
	if (!runtime || !record) return { ok: false, error: "It is between sessions; try again" };
	const { pi, ctx } = runtime;
	switch (command.command) {
		case "record":
			return { ok: true, said: "", record };
		case "pick-model": {
			const why = pickModelInThisAgent();
			return why ? { ok: false, error: why } : { ok: true, said: "Opened its model picker" };
		}
		case "review": {
			const why = reviewFromShortcut();
			return why ? { ok: false, error: why } : { ok: true, said: "Opened its review picker" };
		}
		case "stop":
			return await stopRun(ctx, record);
		case "message": {
			if (record.state === "waiting") {
				return {
					ok: false,
					error: `It is waiting for your answer${record.detail ? ` to "${record.detail}"` : ""}; go to it to answer`,
				};
			}
			const idle = ctx.isIdle();
			pi.sendUserMessage(command.text, idle ? undefined : { deliverAs: "steer" });
			log("sessions", `took a message from the orchestrator${idle ? "" : " while working, to steer its run"}`);
			return { ok: true, said: idle ? "Sent" : "Sent, to steer its run" };
		}
		case "notice": {
			if (ctx.hasUI) ctx.ui.notify(command.text, "warning");
			pi.sendMessage(
				{ customType: NOTICE_MESSAGE, content: command.text, display: true },
				{ deliverAs: ctx.isIdle() ? "nextTurn" : "steer" },
			);
			for (const listener of shared.noticeListeners) listener(command.from);
			log("sessions", `took a notice from another agent: ${command.text}`);
			return { ok: true, said: "Told" };
		}
	}
}

async function listen(socket: string): Promise<Server | undefined> {
	try {
		ensureSocketDir(openSessionsDir(home));
		ensureSocketDir(dirname(socket));
		// One there is an earlier agent's that had this pid and did not exit cleanly.
		rmSync(socket, { force: true });
		return await serveSessionCommands(socket, answerCommand);
	} catch (error) {
		log("sessions", `the open session takes no commands: ${(error as Error).message}`);
		return undefined;
	}
}

let watchingExit = false;

/** Publishes the agent's open session while it runs in pi's interactive mode. */
export function openSession(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		shared.runtime = { pi, ctx };
		tracker.started(ctx.isIdle());
		const title = sessionTitle(ctx);
		const session = {
			id: ctx.sessionManager.getSessionId(),
			file: ctx.sessionManager.getSessionFile(),
			title,
		};
		const changes = {
			session,
			cwd: ctx.cwd,
			workspace: workspaceOf(ctx.cwd),
			model: modelOf(pi, ctx),
			...shared.task,
		};
		reportTitle(shownTitle(changes));
		if (shared.record) {
			publish({ ...changes, context: contextOf(ctx) });
			return;
		}
		const paths = openSessionPaths(process.pid, home);
		const herdrPane = findHerdrPane();
		const herdrSession = process.env.HERDR_SOCKET_PATH;
		const now = Date.now();
		shared.record = {
			pid: process.pid,
			started: now,
			castro: thisBuild(),
			restarts: true,
			socket: paths.socket,
			herdr: herdrPane && herdrSession ? { session: herdrSession, pane: herdrPane.paneId } : undefined,
			casterm: castermPlace(),
			...changes,
			context: contextOf(ctx),
			...tracker.current,
			updated: now,
		};
		shared.server = listen(paths.socket);
		if (!watchingExit) {
			watchingExit = true;
			// Its commands in the background, which leave its state as it is: a session idle meanwhile is idle.
			backgroundCommands().onChange(() => {
				const running = backgroundCommands().running() || undefined;
				if (shared.record && shared.record.background !== running) publish({ background: running });
			});
			// Synchronous, so a record never outlives its agent when it exits on its own.
			process.once("exit", withdraw);
		}
		publish({});
	});

	pi.on("session_shutdown", (event) => {
		// Its context goes stale as pi replaces the session, so commands until the next one starts are refused.
		if (shared.runtime?.pi === pi) shared.runtime = undefined;
		if (event.reason === "quit") withdraw();
	});

	pi.on("session_info_changed", (_event, ctx) => {
		const record = shared.record;
		if (!record) return;
		const title = sessionTitle(ctx);
		const session = { ...record.session, title };
		if (shownTitle({ ...record, session }) !== shownTitle(record)) reportTitle(shownTitle({ ...record, session }));
		publish({ session });
	});

	// The first prompt titles a session you have not named, whoever sent it.
	pi.on("message_start", (event) => {
		const record = shared.record;
		if (!record || record.session.title || event.message.role !== "user") return;
		const title = promptTitle(textOf(event.message.content));
		if (!title) return;
		const session = { ...record.session, title };
		if (!record.task) reportTitle(title);
		publish({ session });
	});

	pi.on("agent_start", () => {
		tracker.runStarted();
		publish({});
	});

	pi.on("tool_execution_start", (event, ctx) => {
		if (event.parentToolCallId) return;
		tracker.toolStarted(describeToolCall(event.toolName, event.args, ctx.cwd));
		publish({});
	});

	pi.on("message_end", (event, ctx) => {
		const { message } = event;
		if (message.role !== "assistant") return;
		tracker.answered(textOf(message.content));
		publish({ context: contextOf(ctx) });
	});

	pi.on("agent_end", (event) => {
		const last = [...event.messages].reverse().find((message) => message.role === "assistant");
		const stopReason = last && "stopReason" in last ? last.stopReason : undefined;
		const error = last && "errorMessage" in last ? last.errorMessage : undefined;
		tracker.runEnded({
			error: stopReason === "error" ? (error ?? "The run failed") : undefined,
			aborted: stopReason === "aborted",
		});
	});

	pi.on("agent_settled", (event, ctx) => {
		tracker.settled(event.aborted);
		publish({ context: contextOf(ctx) });
	});

	pi.on("ui_prompt_start", (event) => {
		if (isOwnOverlay(event.kind)) return;
		tracker.promptOpened(promptQuestion(event.kind, event.title));
		publish({});
	});

	pi.on("ui_prompt_end", (event, ctx) => {
		if (isOwnOverlay(event.kind)) return;
		tracker.promptClosed(ctx.isIdle());
		publish({});
	});

	pi.on("model_select", (_event, ctx) => publish({ model: modelOf(pi, ctx), context: contextOf(ctx) }));
	pi.on("thinking_level_select", (_event, ctx) => publish({ model: modelOf(pi, ctx) }));
	pi.on("session_compact", (_event, ctx) => publish({ context: contextOf(ctx) }));
	pi.on("session_tree", (_event, ctx) => publish({ context: contextOf(ctx) }));
}

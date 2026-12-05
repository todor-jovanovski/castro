// Two agents changing files in one checkout get in each other's way: one's branch switch moves the other's commits, and
// one's `git add -A` takes the other's changes. So when an agent starts changing files, with its edit and write tools,
// in a checkout where another open session changed files lately, Castro tells you and both agents, once for each
// other session; a second worktree is the way to run a second task beside the first (the spec's "Several agents").
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { log } from "../log.ts";
import { sendSessionCommand } from "../sessions/commands.ts";
import { type OpenSessionRecord, openSessions } from "../sessions/open-sessions.ts";
import { titleOf } from "../sessions/overview.ts";
import { currentOpenSession, NOTICE_MESSAGE, noteFileChange, onNotice } from "./open-session.ts";

/** How lately another session must have changed files to count as changing them still. */
export const CHANGING_MS = 20 * 60 * 1000;

const FILE_TOOLS = new Set(["edit", "write"]);

/** The other open sessions changing files in a checkout lately, which a session starting to change files there meets. */
export function othersChanging(
	records: readonly OpenSessionRecord[],
	me: Pick<OpenSessionRecord, "pid" | "workspace">,
	now: number,
): OpenSessionRecord[] {
	return records.filter(
		(record) =>
			record.pid !== me.pid &&
			record.workspace === me.workspace &&
			record.changed !== undefined &&
			now - record.changed < CHANGING_MS,
	);
}

function keyOf(record: Pick<OpenSessionRecord, "pid" | "started">): string {
	return `${record.pid}@${record.started}`;
}

/**
 * The other sessions this agent's sessions have been told of, or told, by their pid@started, kept at module level, as
 * pi rebuilds the extension runtime on /reload and as it replaces the session.
 */
const told = new Set<string>();

// An agent that told this one of itself needs no telling back.
onNotice((from) => {
	if (from) told.add(from);
});

export function secondWriter(pi: ExtensionAPI): void {
	/** What the agent is told with its tool call's result, by the call's id. */
	const pending = new Map<string, string>();

	pi.registerMessageRenderer(NOTICE_MESSAGE, (message, _options, theme) => {
		const text = typeof message.content === "string" ? message.content : "";
		return new Text(`${theme.fg("warning", "◆")} ${theme.fg("muted", text)}`, 1, 0);
	});

	pi.on("tool_call", (event, ctx) => {
		if (event.parentToolCallId || !FILE_TOOLS.has(event.toolName)) return;
		const me = currentOpenSession();
		if (!me) return;
		const now = Date.now();
		const others = othersChanging(openSessions(), me, now).filter((record) => !told.has(keyOf(record)));
		noteFileChange(now);
		if (others.length === 0) return;
		for (const other of others) told.add(keyOf(other));
		const names = others.map((other) => `"${titleOf(other)}"`).join(", ");
		const here = `Another agent, ${names}, is changing files in this checkout too (${me.workspace}). Its branch switches and commits reach your work, and a git add -A would take its changes: stage only your own files, and do not switch branches without asking. A worktree of its own is the way to work beside it.`;
		pending.set(event.toolCallId, here);
		tellYou(ctx, `${names} is changing files in this checkout too`);
		log("sessions", `started changing files in ${me.workspace}, which ${names} is changing too`);
		const there = `Another agent, "${titleOf(me)}", started changing files in this checkout too (${me.workspace}). Its branch switches and commits reach your work, and a git add -A would take its changes: stage only your own files, and do not switch branches without asking.`;
		for (const other of others) {
			void sendSessionCommand(other.socket, { command: "notice", text: there, from: keyOf(me) }).then((answer) => {
				if (!answer.ok) log("sessions", `could not tell "${titleOf(other)}": ${answer.error}`);
			});
		}
	});

	pi.on("tool_result", (event) => {
		const notice = pending.get(event.toolCallId);
		if (!notice) return;
		pending.delete(event.toolCallId);
		return { content: [...event.content, { type: "text", text: `\n\n${notice}` }] };
	});
}

function tellYou(ctx: ExtensionContext, text: string): void {
	if (ctx.hasUI) ctx.ui.notify(text, "warning");
}

// The orchestrator's overview (CONTEXT.md, "Orchestrator"): every open session, by workspace, with those that wait for
// you first: a question to answer, then a failed run, then a finished one, then those still working.
import { basename } from "node:path";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";

export interface WorkspaceGroup {
	workspace: string;
	label: string;
	sessions: OpenSessionRecord[];
}

const URGENCY: Record<SessionState, number> = { waiting: 0, failed: 1, idle: 2, working: 3 };

/** Sessions in the order they need you: the longest waiting question first, then the latest failure or answer. */
export function compareSessions(a: OpenSessionRecord, b: OpenSessionRecord): number {
	const urgency = URGENCY[a.state] - URGENCY[b.state];
	if (urgency !== 0) return urgency;
	if (a.state === "waiting" || a.state === "working") return a.since - b.since || a.pid - b.pid;
	return b.since - a.since || a.pid - b.pid;
}

/** Open sessions grouped by workspace, the groups in the order of their most pressing session. */
export function groupByWorkspace(records: readonly OpenSessionRecord[]): WorkspaceGroup[] {
	const groups = new Map<string, OpenSessionRecord[]>();
	for (const record of records) {
		const group = groups.get(record.workspace);
		if (group) group.push(record);
		else groups.set(record.workspace, [record]);
	}
	return [...groups.entries()]
		.map(([workspace, sessions]) => ({
			workspace,
			label: basename(workspace) || workspace,
			sessions: sessions.sort(compareSessions),
		}))
		.sort((a, b) => {
			const first = (group: WorkspaceGroup) => group.sessions[0] as OpenSessionRecord;
			return compareSessions(first(a), first(b)) || a.label.localeCompare(b.label);
		});
}

/** How many sessions wait for an answer from you. */
export function waitingCount(records: readonly OpenSessionRecord[]): number {
	return records.filter((record) => record.state === "waiting").length;
}

/** A session's title, or what stands for one before its first message. */
export function titleOf(record: OpenSessionRecord): string {
	return record.session.title ?? "New session";
}

/** One line per open session, for castro sessions --list. */
export function listLines(records: readonly OpenSessionRecord[]): string[] {
	return groupByWorkspace(records).flatMap((group) => [
		`${group.label}  ${group.workspace}`,
		...group.sessions.map((record) =>
			[
				`  ${record.state.padEnd(8)}`,
				titleOf(record),
				record.detail ? `— ${record.detail}` : "",
				record.background ? `[${record.background} in background]` : "",
				record.herdr ? `(herdr pane ${record.herdr.pane})` : `(pid ${record.pid})`,
			]
				.filter(Boolean)
				.join("  "),
		),
	]);
}

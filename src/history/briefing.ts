// A new session's briefing (CONTEXT.md, "Briefing"; the spec's "Tasks and sessions"): the project's open tasks, the
// one on the current branch first, each with its goal and progress; the last sessions of all its worktrees that did
// something, each with when, its task, its line and its id; and how many open ideas it has. It goes into the system
// prompt as the session starts, so it stays under about 600 tokens, each line cut to one short line.
import { oneLine } from "../agent/session-state.ts";
import { estimateTokens } from "../tasks/task-state.ts";
import { goal, isStale, progress, type Task } from "../tasks/tasks.ts";
import { sessionLine } from "./session-facts.ts";
import type { IndexedSession } from "./session-index.ts";

export const BRIEFING_TOKEN_CAP = 600;
/** At most how many open tasks and sessions a briefing names, as the spec's "about 8" and "5 to 8". */
export const MAX_TASKS = 8;
export const MAX_SESSIONS = 8;
const MAX_GOAL = 100;
/** A session's id as a briefing shows it: pi's ids begin with their time, so this much tells one from another. */
const SHORT_ID = 13;

export interface BriefingInput {
	/** The project's name, as castro for its folder castro-3f9a1c2e. */
	project: string;
	/** Its open tasks. */
	tasks: readonly Task[];
	/** The branch the session starts on, whose task comes first. */
	branch?: string;
	/** Its sessions that did something, the latest first. */
	sessions: readonly IndexedSession[];
	/** Every task's name by its id, finished ones too, for the sessions that worked on them. */
	taskNames: ReadonlyMap<string, string>;
	ideas: number;
	now: number;
}

/** How long ago, in a word or two: 5m ago, 3h ago, yesterday, 4d ago, 3w ago. */
export function ago(then: number, now: number): string {
	const minutes = Math.max(0, Math.round((now - then) / 60_000));
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.round(hours / 24);
	if (days === 1) return "yesterday";
	if (days < 14) return `${days}d ago`;
	return `${Math.round(days / 7)}w ago`;
}

export function shortSessionId(id: string): string {
	return id.slice(0, SHORT_ID);
}

function taskLine(task: Task, now: number): string {
	const { done, total } = progress(task);
	const bits = [
		task.branches.length > 0 ? `${task.branches.length === 1 ? "branch" : "branches"} ${task.branches.join(", ")}` : "",
		isStale(task, now) ? "stale" : "",
		ago(task.worked, now),
	].filter(Boolean);
	const label = total > 0 ? `${task.name} ${done}/${total}` : task.name;
	return `- ${label} (${bits.join(", ")}): ${oneLine(goal(task), MAX_GOAL) || "no goal yet"}`;
}

function sessionEntry(session: IndexedSession, taskNames: ReadonlyMap<string, string>, now: number): string {
	const tasks = session.digest.tasks.flatMap((id) => taskNames.get(id) ?? []);
	const task = tasks.length > 0 ? `, ${tasks.join(", ")}` : "";
	return `- ${ago(session.active, now)}${task}: ${sessionLine(session.digest)} (${shortSessionId(session.id)})`;
}

function onBranch(task: Task, branch: string | undefined): boolean {
	return branch !== undefined && task.branches.includes(branch);
}

function render(input: BriefingInput, tasks: readonly Task[], sessions: readonly IndexedSession[]): string {
	const lines = [`Briefing on the project ${input.project}, as this session started:`];
	if (tasks.length > 0) {
		const first = tasks[0] && onBranch(tasks[0], input.branch) ? "this branch's first, then " : "";
		lines.push(`Open tasks, ${first}by when they were last worked on:`);
		for (const task of tasks) lines.push(taskLine(task, input.now));
	}
	if (sessions.length > 0) {
		lines.push("Its latest sessions that did something, by id, which the history tool reads:");
		for (const session of sessions) lines.push(sessionEntry(session, input.taskNames, input.now));
	}
	if (input.ideas > 0)
		lines.push(
			`The project has ${input.ideas} open ${input.ideas === 1 ? "idea" : "ideas"}; the idea tool lists them.`,
		);
	return lines.join("\n");
}

/** The briefing, or nothing for a project with no open tasks, sessions or ideas to tell of. */
export function renderBriefing(input: BriefingInput): string {
	if (input.tasks.length === 0 && input.sessions.length === 0 && input.ideas === 0) return "";
	const rank = (task: Task) => (onBranch(task, input.branch) ? 0 : 1);
	let tasks = [...input.tasks].sort((a, b) => rank(a) - rank(b) || b.worked - a.worked).slice(0, MAX_TASKS);
	let sessions = input.sessions.slice(0, MAX_SESSIONS);
	let text = render(input, tasks, sessions);
	// Past its cap, the oldest sessions go first, then the least recent tasks, but never the branch's.
	while (estimateTokens(text) > BRIEFING_TOKEN_CAP && (sessions.length > 0 || tasks.length > 1)) {
		if (sessions.length > 0) sessions = sessions.slice(0, -1);
		else tasks = tasks.slice(0, -1);
		text = render(input, tasks, sessions);
	}
	return text;
}

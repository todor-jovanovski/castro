// The orchestrator's overview (CONTEXT.md, "Orchestrator"): every open session, by workspace, with those that wait for
// you first: a question to answer, then a failed run, then a finished one, then those still working; and below each
// project's sessions, its open tasks no open session works on, with projects that have only those last.
import { basename } from "node:path";
import { goal, type Task, taskLabel } from "../tasks/tasks.ts";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";

/** A project's open tasks, for the orchestrator. */
export interface ProjectTasks {
	/** Its folder under ~/.castro/projects. */
	project: string;
	label: string;
	/** Its main checkout, as an agent last found it. */
	main?: string;
	tasks: Task[];
}

export type OverviewRow =
	| { kind: "workspace"; label: string; workspace: string }
	| { kind: "session"; record: OpenSessionRecord }
	/** A project with open tasks and no open session. */
	| { kind: "project"; label: string; path?: string }
	| { kind: "task"; project: ProjectTasks; task: Task };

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

/** What shows for a session: its task's name and progress, or else its title, or what stands for one before either. */
export function titleOf(record: OpenSessionRecord): string {
	return record.task?.label ?? record.session.title ?? "New session";
}

/**
 * The orchestrator's rows: each workspace's sessions, and after the last workspace of each project its open tasks that
 * no open session works on, then the projects with open tasks and no open session, by name.
 */
export function overviewRows(records: readonly OpenSessionRecord[], projects: readonly ProjectTasks[]): OverviewRow[] {
	const worked = new Set(records.flatMap((record) => (record.task ? [record.task.id] : [])));
	const idle = new Map(
		projects.map((project) => [project, project.tasks.filter((task) => !worked.has(task.id))] as const),
	);
	const byDir = new Map(projects.map((project) => [project.project, project]));
	const groups = groupByWorkspace(records);
	const rows: OverviewRow[] = [];
	const shown = new Set<ProjectTasks>();
	const taskRows = (project: ProjectTasks): OverviewRow[] =>
		(idle.get(project) ?? []).map((task) => ({ kind: "task", project, task }));
	groups.forEach((group, index) => {
		rows.push({ kind: "workspace", label: group.label, workspace: group.workspace });
		for (const record of group.sessions) rows.push({ kind: "session", record });
		const dir = group.sessions.find((record) => record.project)?.project;
		const project = dir ? byDir.get(dir) : undefined;
		if (!project || shown.has(project)) return;
		const later = groups.slice(index + 1).some((other) => other.sessions.some((record) => record.project === dir));
		if (later) return;
		shown.add(project);
		rows.push(...taskRows(project));
	});
	const rest = projects
		.filter((project) => !shown.has(project) && (idle.get(project)?.length ?? 0) > 0)
		.sort((a, b) => a.label.localeCompare(b.label));
	for (const project of rest) {
		rows.push({ kind: "project", label: project.label, path: project.main }, ...taskRows(project));
	}
	return rows;
}

/** One line per open session, and per open task no session works on, for castro sessions --list. */
export function listLines(records: readonly OpenSessionRecord[], projects: readonly ProjectTasks[] = []): string[] {
	return overviewRows(records, projects).map(listLine);
}

function listLine(row: OverviewRow): string {
	if (row.kind === "workspace") return `${row.label}  ${row.workspace}`;
	if (row.kind === "project") return row.path ? `${row.label}  ${row.path}` : row.label;
	if (row.kind === "task")
		return [`  ${"task".padEnd(8)}`, taskLabel(row.task), goal(row.task) ? `— ${goal(row.task)}` : ""]
			.filter(Boolean)
			.join("  ");
	const { record } = row;
	return [
		`  ${record.state.padEnd(8)}`,
		titleOf(record),
		record.detail ? `— ${record.detail}` : "",
		record.background ? `[${record.background} in background]` : "",
		record.herdr
			? `(herdr pane ${record.herdr.pane})`
			: record.casterm
				? `(Casterm pane ${record.casterm.pane})`
				: `(pid ${record.pid})`,
	]
		.filter(Boolean)
		.join("  ");
}

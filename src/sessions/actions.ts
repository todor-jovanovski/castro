// What the orchestrator does with a session: goes to its pane in Casterm, or says how to resume it in any other terminal;
// stops its run; sends it a message. And with a task: starts an agent on it, or on a new one.
import { existsSync } from "node:fs";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { log } from "../log.ts";
import { sendSessionCommand } from "./commands.ts";
import type { OpenSessionRecord } from "./open-sessions.ts";
import { titleOf } from "./overview.ts";
import type { SessionActions } from "./sessions-view.ts";
import { placeOf, type Started, startOnTask, typedPath } from "./task-start.ts";

export interface Went {
	/** Whether you are there now, as in the Casterm the orchestrator runs in. */
	there: boolean;
	said: string;
}

/** The command that resumes a session once its agent quits, or undefined for one kept only in memory. */
export function resumeCommand(record: OpenSessionRecord): string | undefined {
	const file = record.session.file;
	if (!file) return undefined;
	return `castro --session ${/^[\w./~:@+-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`}`;
}

/** What to say of a session outside Casterm, which has no pane to go to. */
export function outsideCasterm(record: OpenSessionRecord): string {
	const resume = resumeCommand(record);
	const runs = `"${titleOf(record)}" runs outside Casterm, as pid ${record.pid} in ${record.cwd}`;
	return resume ? `${runs}; once it quits, ${resume} resumes it` : `${runs}, kept only in memory`;
}

/** Goes to a session's pane in Casterm, wherever it was moved. */
export async function goToSession(record: OpenSessionRecord, env: NodeJS.ProcessEnv = process.env): Promise<Went> {
	const place = record.casterm;
	if (!place) return { there: false, said: outsideCasterm(record) };
	if (!existsSync(place.socket)) return { there: false, said: "Its Casterm does not run" };
	const api = new CastermApi(place.socket);
	if (!(await api.hasPane(place.pane))) return { there: false, said: "Casterm no longer has its pane" };
	await api.focus(place.pane);
	log("sessions", `went to the session "${titleOf(record)}" in Casterm's pane ${place.pane}`);
	const here = env.CASTERM_SOCKET === place.socket;
	return { there: here, said: here ? "" : `Casterm shows it in pane ${place.pane}` };
}

/**
 * The orchestrator's actions on sessions and tasks, going to a session as the caller says, and saying what an agent
 * started outside Casterm as it says: there, the command that starts it.
 */
export function sessionActions(
	go: SessionActions["go"],
	started: (started: Started) => { close: boolean; said?: string },
	env: NodeJS.ProcessEnv = process.env,
): SessionActions {
	const casterm = castermPlace(env);
	return {
		go,
		stop: (record) => sendSessionCommand(record.socket, { command: "stop" }),
		message: (record, text) => sendSessionCommand(record.socket, { command: "message", text }),
		placeFor: (target) => (target.kind === "task" ? placeOf(target.task, target.project.main) : (target.main ?? "")),
		start: async (target, typed) => {
			const result = await startOnTask(
				typedPath(typed),
				target.kind === "task" ? { task: target.task, main: target.project.main } : target,
				casterm && new CastermApi(casterm.socket),
			);
			return result.there ? { close: true } : started(result);
		},
	};
}

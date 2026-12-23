// What the orchestrator does with a session: goes to its herdr pane, wherever it is, or says how to resume it outside
// herdr; stops its run; sends it a message. And with a task: starts an agent on it, or on a new one.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { CastermApi, type CastermPlace, castermPlace } from "../casterm/api.ts";
import { HerdrApi } from "../herdr/api.ts";
import { log } from "../log.ts";
import { sendSessionCommand } from "./commands.ts";
import type { OpenSessionRecord } from "./open-sessions.ts";
import { titleOf } from "./overview.ts";
import type { SessionActions } from "./sessions-view.ts";
import { placeOf, type Started, startOnTask, typedPath } from "./task-start.ts";

export interface Went {
	/** Whether you are there now, as in the herdr session the orchestrator runs in. */
	there: boolean;
	said: string;
}

/** The command that resumes a session once its agent quits, or undefined for one kept only in memory. */
export function resumeCommand(record: OpenSessionRecord): string | undefined {
	const file = record.session.file;
	if (!file) return undefined;
	return `castro --session ${/^[\w./~:@+-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`}`;
}

/** What to say of a session outside herdr, which has no pane to go to. */
export function outsideHerdr(record: OpenSessionRecord): string {
	const resume = resumeCommand(record);
	const runs = `"${titleOf(record)}" runs outside herdr, as pid ${record.pid} in ${record.cwd}`;
	return resume ? `${runs}; once it quits, ${resume} resumes it` : `${runs}, kept only in memory`;
}

/** Goes to a session's herdr pane, focused in every client of its herdr session, which moves to its workspace. */
export async function goToSession(record: OpenSessionRecord, env: NodeJS.ProcessEnv = process.env): Promise<Went> {
	if (record.casterm) return goToCastermPane(record, record.casterm, env);
	const herdr = record.herdr;
	if (!herdr) return { there: false, said: outsideHerdr(record) };
	// herdr session delete removes the folder holding its socket.
	if (!existsSync(dirname(herdr.session))) return { there: false, said: "Its herdr session is gone" };
	const api = new HerdrApi(herdr.session, 3000);
	// By the id it started with, which herdr resolves to where the pane is now if it moved to another workspace.
	const pane = await api.pane(herdr.pane);
	if (!pane) return { there: false, said: "herdr no longer has its pane" };
	await api.request("pane.focus", { pane_id: pane.pane_id });
	log("sessions", `went to the session "${titleOf(record)}" in ${pane.pane_id}`);
	const here = env.HERDR_SOCKET_PATH === herdr.session;
	return { there: here, said: here ? "" : `herdr shows it in ${pane.pane_id}, in its own herdr session` };
}

async function goToCastermPane(record: OpenSessionRecord, place: CastermPlace, env: NodeJS.ProcessEnv): Promise<Went> {
	if (!existsSync(place.socket)) return { there: false, said: "Its Casterm does not run" };
	const api = new CastermApi(place.socket);
	if (!(await api.pane(place.pane))) return { there: false, said: "Casterm no longer has its pane" };
	await api.focus(place.pane);
	log("sessions", `went to the session "${titleOf(record)}" in Casterm's pane ${place.pane}`);
	const here = env.CASTERM_SOCKET === place.socket;
	return { there: here, said: here ? "" : `Casterm shows it in pane ${place.pane}` };
}

/**
 * The orchestrator's actions on sessions and tasks, going to a session as the caller says, and saying what an agent
 * started outside herdr as it says: there, the command that starts it.
 */
export function sessionActions(
	go: SessionActions["go"],
	started: (started: Started) => { close: boolean; said?: string },
	env: NodeJS.ProcessEnv = process.env,
): SessionActions {
	const casterm = castermPlace(env);
	const socket = env.HERDR_ENV === "1" ? env.HERDR_SOCKET_PATH : undefined;
	return {
		go,
		stop: (record) => sendSessionCommand(record.socket, { command: "stop" }),
		message: (record, text) => sendSessionCommand(record.socket, { command: "message", text }),
		placeFor: (target) => (target.kind === "task" ? placeOf(target.task, target.project.main) : (target.main ?? "")),
		start: async (target, typed) => {
			const path = typedPath(typed);
			const herdr = socket ? new HerdrApi(socket, 30_000) : undefined;
			const result = await startOnTask(
				path,
				target.kind === "task" ? { task: target.task, main: target.project.main } : target,
				herdr,
				casterm && new CastermApi(casterm.socket),
			);
			return result.there ? { close: true } : started(result);
		},
	};
}

// Where the agent's runs show: in the herdr workspace or the Casterm session it works in.
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { castermRunPanes } from "../casterm/runs.ts";
import { HerdrApi } from "../herdr/api.ts";
import { herdrPlace } from "../herdr/place.ts";
import { herdrRunPanes } from "../herdr/run-panes.ts";
import type { RunPanes } from "../runs/panes.ts";

export interface RunsHere {
	/** The herdr session or the Casterm, by its socket. */
	session: string;
	workspace: string;
	panes: RunPanes;
}

/** Undefined for an agent in neither, which has no panes to run things in. */
export async function runsHere(env: NodeJS.ProcessEnv = process.env): Promise<RunsHere | undefined> {
	const casterm = castermPlace(env);
	if (casterm) {
		const api = new CastermApi(casterm.socket);
		const session = await api.sessionOf(casterm.pane);
		if (!session) return undefined;
		return { session: casterm.socket, workspace: `casterm-${session.id}`, panes: castermRunPanes(api, session.id) };
	}
	const herdr = await herdrPlace(env);
	if (!herdr) return undefined;
	const panes = herdrRunPanes(new HerdrApi(herdr.session), herdr.workspace);
	return { session: herdr.session, workspace: herdr.workspace, panes };
}

// Runs in Casterm: each in a pane of its session's Runs tab, where Casterm marks it as one.
import type { RunPanes } from "../runs/panes.ts";
import type { CastermApi } from "./api.ts";

/** This castro, for a pane that starts another: the same version on the same Node. */
export function thisCastro(...args: string[]): string[] {
	return [process.execPath, ...process.execArgv, process.argv[1] ?? "castro", ...args];
}

export function castermRunPanes(api: CastermApi, session: number): RunPanes {
	return {
		isOpen: async (pane) => (await api.pane(Number(pane))) !== undefined,
		start: async ({ name, cwd, env }) => {
			await api.newTab(session, { command: thisCastro("__run"), cwd, env, run: name, background: true });
		},
	};
}

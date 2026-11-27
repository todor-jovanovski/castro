// The offers to import (ADR-0015): once, on the first interactive castro run that finds a pi setup, and once for a
// project with a .pi folder but no .castro folder. Whatever you answer is remembered, so neither is asked twice.
// Kept apart from the import itself, so that an ordinary start only reads one small file.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readJsonObject, updateJsonObject } from "../json-file.ts";
import { isDirectory } from "./files.ts";

export type Offer = "setup" | "project";

/** pi's own folder, as pi finds it. */
export function piAgentDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
	const configured = env.PI_CODING_AGENT_DIR;
	if (!configured) return join(home, ".pi", "agent");
	return configured === "~" || configured.startsWith("~/") ? join(home, configured.slice(1)) : resolve(configured);
}

/** In ~/.castro, under a name pi does not read when Castro runs in your home folder. */
export function offersFile(home: string = homedir()): string {
	return join(home, ".castro", "import-offers.json");
}

interface OffersState {
	setupOffered: boolean;
	answeredProjects: string[];
}

function readState(file: string): OffersState {
	return stateOf(readJsonObject(file) ?? {});
}

function stateOf(json: Record<string, unknown>): OffersState {
	return {
		setupOffered: json.setupOffered === true,
		answeredProjects: Array.isArray(json.answeredProjects) ? json.answeredProjects.map(String) : [],
	};
}

/** Which offer, if any, a session starting in cwd should make first. */
export function dueOffer(cwd: string, piAgentDir: string, home: string = homedir()): Offer | undefined {
	const state = readState(offersFile(home));
	if (!state.setupOffered && existsSync(piAgentDir)) return "setup";
	const project = resolve(cwd);
	if (project === resolve(home) || state.answeredProjects.includes(project)) return undefined;
	return isDirectory(join(project, ".pi")) && !existsSync(join(project, ".castro")) ? "project" : undefined;
}

/** Records that the offer of your pi setup was made, and that a project's was, so they are not made again. */
export function recordOffers(answered: { setup?: boolean; project?: string }, home: string = homedir()): void {
	updateJsonObject(offersFile(home), (current) => {
		const state = stateOf(current);
		if (answered.setup) state.setupOffered = true;
		const project = answered.project && resolve(answered.project);
		if (project && !state.answeredProjects.includes(project)) state.answeredProjects.push(project);
		return { ...current, ...state };
	});
}

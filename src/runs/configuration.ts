// Run configurations (CONTEXT.md): what Castro knows how to start, found in a project's own files or defined in its run
// file, as docs/phase-4-plan.md's step 1 lays them out. Each source module reads one kind of file into these.
import { dirname, relative } from "node:path";

/** How Castro tells that a run is ready: a line its output prints, a port that answers, or an address that answers. */
export type Readiness = { log: string } | { port: number } | { url: string };

export interface RunConfiguration {
	/** Its name, which says where it comes from, as npm:web/dev; the run file's own have bare names. */
	name: string;
	/** Where it comes from: its file, relative to the checkout, or the run file. */
	source: string;
	/** The command line a shell runs. */
	command: string;
	/** The folder it runs in. */
	cwd: string;
	/** What it adds to the environment. */
	env: Record<string, string>;
	/** Its readiness signal, when it has one of its own; otherwise what Castro knows of common servers applies. */
	ready?: Readiness;
	/** The runs it waits for, by name: each started first, and ready before it starts. */
	after: string[];
	/** A phone app's run: what its command builds, and the device the run file names, if any. */
	phone?: PhoneRun;
}

/** A MAUI app's run on a phone: castro __phone-run builds it, installs it and follows it there. */
export interface PhoneRun {
	platform: "android" | "ios";
	/** The project file, relative to the run's folder. */
	project: string;
	/** The target framework it builds, as net10.0-android. */
	framework: string;
	device?: string;
}

/** Run configurations that start together, in a set order. */
export interface RunGroup {
	name: string;
	source: string;
	runs: string[];
}

/** What one source found: run configurations, groups, and what it could not read, one line each, for the agent. */
export interface Found {
	configurations: RunConfiguration[];
	groups: RunGroup[];
	problems: string[];
}

export function found(parts: Partial<Found> = {}): Found {
	return { configurations: parts.configurations ?? [], groups: parts.groups ?? [], problems: parts.problems ?? [] };
}

export function merged(all: readonly Found[]): Found {
	return {
		configurations: all.flatMap((one) => one.configurations),
		groups: all.flatMap((one) => one.groups),
		problems: all.flatMap((one) => one.problems),
	};
}

/**
 * A name from a source's kind, the folder of the file it comes from and its own name: npm:dev at the checkout's root,
 * npm:web/dev for web/package.json, so a name stays the same in every worktree of the project.
 */
export function sourceName(kind: string, root: string, file: string, own: string): string {
	const folder = relative(root, dirname(file));
	return folder ? `${kind}:${folder}/${own}` : `${kind}:${own}`;
}

/** A file's path as the agent reads it: relative to the checkout. */
export function shown(root: string, file: string): string {
	return relative(root, file) || file;
}

/** The first line of an error's message, for a problem's line. */
export function firstLine(error: unknown): string {
	return String((error as Error)?.message ?? error)
		.split("\n")[0]
		?.trim() as string;
}

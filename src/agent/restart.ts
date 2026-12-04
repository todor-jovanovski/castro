// /restart and /restart-and-clear (the spec's "Restarting the agent"): the agent quits as /quit has it quit, then starts
// again in its place on the version of Castro that is current now, continuing its session or in a new one. It replaces
// its own process (execve) rather than starting another, so it keeps its pid, its terminal and its herdr pane.
import { accessSync, constants, writeSync } from "node:fs";
import { type ExtensionAPI, type ExtensionCommandContext, parseArgs } from "@earendil-works/pi-coding-agent";
import { keepPaneForRestart } from "../herdr/agent-reporting.ts";
import { log } from "../log.ts";
import { type InstallLayout, installLayout } from "../setup/install-layout.ts";
import { installedVersionOfThisProcess } from "../setup/running.ts";
import { backgroundCommands } from "./background-tools.ts";
import { startingEnvironment } from "./environment.ts";

/** Clears the screen and its scrollback, as pi does when it shows another session. */
const CLEAR_SCREEN = "\x1b[2J\x1b[H\x1b[3J";

let piArgs: readonly string[] = [];

/** Keeps the command line pi was started with, which a restart starts it again with. */
export function rememberPiArgs(args: readonly string[]): void {
	piArgs = [...args];
}

/** pi's --agent-dir, with its value as typed, which pi takes out of its command line before it parses the rest. */
function takeAgentDir(args: readonly string[]): { agentDir: string[]; rest: string[] } {
	const rest: string[] = [];
	let agentDir: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--") {
			rest.push(...args.slice(i));
			break;
		}
		if (arg === "--agent-dir" && i + 1 < args.length) agentDir = [arg, args[++i] as string];
		else rest.push(arg);
	}
	return { agentDir, rest };
}

/**
 * The command line castro starts again with: the flags it was started with that say how it runs, without those that
 * pick a session, the messages and files to send, or the session's name. Continuing a session, it also leaves out the
 * model, the thinking level and the API key, which the session keeps, as pi's resume command does; a new session
 * starts with them, as castro did.
 */
export function restartArgs(started: readonly string[], session: string | undefined): string[] {
	const { agentDir, rest } = takeAgentDir(started);
	const parsed = parseArgs(rest);
	const args = [...agentDir, ...parsed.resumeFlags];
	if (parsed.offline) args.push("--offline");
	if (parsed.sessionDir !== undefined) args.push("--session-dir", parsed.sessionDir);
	if (parsed.tuiMode !== undefined) args.push("--tui-mode", parsed.tuiMode);
	if (parsed.useTheme !== undefined) args.push("--use-theme", parsed.useTheme);
	if (parsed.verbose) args.push("--verbose");
	// Packages' own flags, with a value in the form that keeps it apart from what follows.
	for (const [name, value] of parsed.unknownFlags) {
		if (value === true) args.push(`--${name}`);
		else if (typeof value === "string") args.push(`--${name}=${value}`);
	}
	if (session !== undefined) return [...args, "--session", session];
	if (parsed.provider !== undefined) args.push("--provider", parsed.provider);
	if (parsed.model !== undefined) args.push("--model", parsed.model);
	if (parsed.thinking !== undefined) args.push("--thinking", parsed.thinking);
	if (parsed.apiKey !== undefined) args.push("--api-key", parsed.apiKey);
	if (parsed.noSession) args.push("--no-session");
	return args;
}

export interface Program {
	file: string;
	/** Its arguments, the program's name first. */
	args: string[];
}

export interface ThisProcess {
	layout: InstallLayout;
	/** The castro.js it runs. */
	script: string;
	execPath: string;
	execArgv: readonly string[];
}

function thisProcess(): ThisProcess {
	return {
		layout: installLayout(),
		script: process.argv[1] ?? "",
		execPath: process.execPath,
		execArgv: process.execArgv,
	};
}

/**
 * What castro starts again as: an installed version through the launcher, which runs the version current now, and a
 * build run from its folder as it was run, so a build made since is the one that starts.
 */
export function restartProgram(args: readonly string[], from: ThisProcess): Program {
	const { layout, script, execPath, execArgv } = from;
	if (installedVersionOfThisProcess(layout, script)) return { file: layout.launcher, args: [layout.launcher, ...args] };
	return { file: execPath, args: [execPath, ...execArgv, script, ...args] };
}

interface ExitingProcess {
	reallyExit(code: number): never;
}

type Execve = (file: string, args: string[], env: NodeJS.ProcessEnv) => never;

/** Replaces the process with the program, clearing the screen first; says why, and returns, if it cannot. */
function become(execve: Execve, program: Program, env: NodeJS.ProcessEnv): void {
	try {
		if (process.stdout.isTTY) writeSync(process.stdout.fd, CLEAR_SCREEN);
	} catch {}
	try {
		execve(program.file, program.args, env);
	} catch (error) {
		const message = (error as Error).message;
		log("restart", `could not start again: ${message}`);
		try {
			writeSync(process.stderr.fd, `Castro could not restart (${message}); run castro to start it again.\n`);
		} catch {}
	}
}

/**
 * Has the process become the program rather than exit, once pi's shutdown has run every exit handler: Node's
 * process.exit ends in process.reallyExit, after the exit event, whose handlers include signal-exit's, which release
 * any file lock pi still holds. An exit with an error, as when the shutdown failed, exits as it would.
 */
function becomeAtExit(execve: Execve, program: Program, env: NodeJS.ProcessEnv): void {
	const exiting = process as unknown as ExitingProcess;
	const exit = exiting.reallyExit.bind(process);
	exiting.reallyExit = (code: number) => {
		if (code === 0) become(execve, program, env);
		return exit(code);
	};
}

/** What restarting stops, as quitting does, if anything. */
function whatStops(working: boolean, background: number): string | undefined {
	const stopped: string[] = [];
	if (working) stopped.push("the agent's run");
	if (background === 1) stopped.push("the command running in the background");
	if (background > 1) stopped.push(`the ${background} commands running in the background`);
	return stopped.length > 0 ? `Restarting stops ${stopped.join(" and ")}, as quitting does.` : undefined;
}

let restarting = false;

async function restart(ctx: ExtensionCommandContext, newSession: boolean): Promise<void> {
	if (restarting) return;
	if (ctx.mode !== "tui") {
		ctx.ui.notify("Only an agent in a terminal restarts.", "warning");
		return;
	}
	const execve = process.execve?.bind(process);
	if (!execve) {
		ctx.ui.notify("Castro cannot restart here, as Node cannot replace its process on this system.", "error");
		return;
	}
	if (!newSession && !ctx.sessionManager.getSessionFile()) {
		ctx.ui.notify(
			"This session is kept only in memory, so a restart cannot continue it; /restart-and-clear starts a new one.",
			"warning",
		);
		return;
	}
	const stops = whatStops(!ctx.isIdle(), backgroundCommands().running());
	if (stops && !(await ctx.ui.confirm("Restart Castro?", stops))) return;
	if (!ctx.isIdle()) {
		ctx.abort();
		await ctx.waitForIdle();
	}

	const session = newSession ? undefined : ctx.sessionManager.getSessionFile();
	const from = thisProcess();
	const program = restartProgram(restartArgs(piArgs, session), from);
	try {
		accessSync(program.file, constants.X_OK);
	} catch (error) {
		ctx.ui.notify(`Castro cannot restart: ${(error as Error).message}`, "error");
		return;
	}
	const version = program.file === from.layout.launcher ? "the current version" : from.script;
	log(
		"restart",
		newSession
			? `restarting on ${version} in a new session`
			: `restarting on ${version}, continuing ${ctx.sessionManager.getSessionId()}`,
	);
	restarting = true;
	keepPaneForRestart();
	becomeAtExit(execve, program, startingEnvironment());
	ctx.shutdown();
}

export function restartCommands(pi: ExtensionAPI): void {
	pi.registerCommand("restart", {
		description: "Restart Castro on its current version, continuing this session",
		handler: (_args, ctx) => restart(ctx, false),
	});
	pi.registerCommand("restart-and-clear", {
		description: "Restart Castro on its current version, in a new session",
		handler: (_args, ctx) => restart(ctx, true),
	});
}

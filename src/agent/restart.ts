// /restart and /restart-and-clear (the spec's "Restarting the agent"): the agent quits as /quit has it quit, then starts
// again in its place on the version of Castro that is current now, continuing its session or in a new one. It replaces
// its own process (execve) rather than starting another, so it keeps its pid, its terminal and its herdr pane. An agent
// of an installed version says when another version becomes current, which /restart moves it to.
import { accessSync, constants, watch, writeSync } from "node:fs";
import { basename } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	parseArgs,
} from "@earendil-works/pi-coding-agent";
import { thisBuild } from "../cli/version.ts";
import { keepPaneForRestart } from "../herdr/agent-reporting.ts";
import { log } from "../log.ts";
import { type InstallLayout, installLayout, readCurrent } from "../setup/install-layout.ts";
import { installedVersionOfThisProcess } from "../setup/running.ts";
import { backgroundCommands } from "./background-tools.ts";
import { startingEnvironment } from "./environment.ts";

/** Clears the screen and its scrollback, as pi does when it shows another session. */
const CLEAR_SCREEN = "\x1b[2J\x1b[H\x1b[3J";
/** How long the install folder has to be still after a change before the agent reads which version is current. */
const CURRENT_SETTLE_MS = 100;

/** Carries the command line castro was first started with through restarts, since a restart leaves some of it out. */
const STARTED_WITH = "CASTRO_STARTED_WITH";
/** Tells the castro a restart starts which one it takes the place of, by its build. */
const RESTARTED_FROM = "CASTRO_RESTARTED_FROM";

let piArgs: readonly string[] = [];
let restartedFrom: string | undefined;

/**
 * The command line castro was started with: the one it was given, or, in a castro a restart started, the one the castro
 * before it was started with, which the restart passed on. It takes the restart's variable out of env, so the commands
 * you and the agent run never see it.
 */
export function startedWith(args: readonly string[], env: NodeJS.ProcessEnv): string[] {
	const passed = env[STARTED_WITH];
	delete env[STARTED_WITH];
	if (passed === undefined) return [...args];
	try {
		const parsed: unknown = JSON.parse(passed);
		if (Array.isArray(parsed) && parsed.every((arg) => typeof arg === "string")) return parsed;
	} catch {}
	return [...args];
}

/** The environment a restart starts castro with: the one castro was started with, its command line and its build. */
export function restartEnvironment(environment: NodeJS.ProcessEnv, started: readonly string[]): NodeJS.ProcessEnv {
	return { ...environment, [STARTED_WITH]: JSON.stringify(started), [RESTARTED_FROM]: thisBuild() };
}

/** Keeps the command line castro was started with, which a restart starts it again with, and what it restarted from. */
export function rememberPiArgs(args: readonly string[]): void {
	piArgs = startedWith(args, process.env);
	restartedFrom = process.env[RESTARTED_FROM];
	delete process.env[RESTARTED_FROM];
}

/** Whether castro was started with --model, which pi gives every session it starts, a resumed one's too. */
export function startedWithModel(): boolean {
	return parseArgs(takeAgentDir(piArgs).rest).model !== undefined;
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
 * pick a session or its task, the messages and files to send, or the session's name. Continuing a session, it also leaves out the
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
	// Packages' own flags, with a value in the form that keeps it apart from what follows; not Castro's --task, which
	// picks the task a new session starts on, as the session keeps its own.
	for (const [name, value] of parsed.unknownFlags) {
		if (name === "task") continue;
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
	becomeAtExit(execve, program, restartEnvironment(startingEnvironment(), piArgs));
	ctx.shutdown();
}

const notice: { ctx?: ExtensionContext; told?: string; watching: boolean } = { watching: false };

/** Says that another version is current, unless it said so for that version already. */
function tellOfCurrent(layout: InstallLayout, running: string): void {
	let current: string | undefined;
	try {
		current = readCurrent(layout);
	} catch {
		return;
	}
	if (!current || current === running) {
		notice.told = undefined;
		return;
	}
	const { ctx } = notice;
	if (!ctx || current === notice.told) return;
	notice.told = current;
	log("restart", `Castro ${current} is the current version, while this agent runs ${running}`);
	ctx.ui.notify(`Castro ${current} is now the current version; /restart starts this agent on it.`, "info");
}

/** Calls back once the install folder settles after a change to which version is current. */
function watchCurrent(layout: InstallLayout, changed: () => void): void {
	let timer: NodeJS.Timeout | undefined;
	try {
		const watcher = watch(layout.root, (_event, file) => {
			if (file && file !== basename(layout.currentFile)) return;
			clearTimeout(timer);
			timer = setTimeout(changed, CURRENT_SETTLE_MS);
			timer.unref();
		});
		watcher.on("error", (error) => log("restart", `stopped watching for another current version: ${error.message}`));
		watcher.unref();
	} catch (error) {
		log("restart", `cannot watch for another current version: ${(error as Error).message}`);
	}
}

/**
 * Says when a version other than the one the agent runs is current, as castro update and castro rollback make one: as
 * each session starts, since pi clears the screen for it, and as the current version changes, which the agent watches
 * the install folder for. Only an agent of an installed version says it; a build run from its folder restarts from it.
 */
function currentVersionNotice(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const layout = installLayout();
		const running = installedVersionOfThisProcess(layout);
		if (!running) return;
		notice.ctx = ctx;
		notice.told = undefined;
		tellOfCurrent(layout, running);
		if (notice.watching) return;
		notice.watching = true;
		watchCurrent(layout, () => tellOfCurrent(layout, running));
	});
	// Its context goes stale as pi replaces the session; a change meanwhile is told as the next one starts.
	pi.on("session_shutdown", () => {
		notice.ctx = undefined;
	});
}

/** Says which version an agent runs now that it was restarted, and which it ran before where that was another. */
function restartNotice(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		const from = restartedFrom;
		restartedFrom = undefined;
		if (from === undefined || ctx.mode !== "tui") return;
		const build = thisBuild();
		ctx.ui.notify(`Restarted on Castro ${build}${from === build ? "" : `, from ${from}`}`, "info");
	});
}

export function restartCommands(pi: ExtensionAPI): void {
	restartNotice(pi);
	currentVersionNotice(pi);
	pi.registerCommand("restart", {
		description: "Restart Castro on its current version, continuing this session",
		handler: (_args, ctx) => restart(ctx, false),
	});
	pi.registerCommand("restart-and-clear", {
		description: "Restart Castro on its current version, in a new session",
		handler: (_args, ctx) => restart(ctx, true),
	});
}

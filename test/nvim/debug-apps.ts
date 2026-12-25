// What the debugger's tests share: the fixtures' apps started and stopped, a stand-in for a run, and commands run under
// the debugger.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, inject } from "vitest";
import type { DebugEvent, RunFollowed } from "../../src/agent/debug-format.ts";
import { withDebuggerHooks } from "../../src/runs/wrapper.ts";
import type { DebugAgent } from "./debug-agent.ts";

// A first run installs js-debug and netcoredbg from their pinned releases, and builds the .NET app.
export const SLOW = { timeout: 240_000 };
export const FIXTURES = join(import.meta.dirname, "..", "fixtures", "debug");

export interface App {
	process: ChildProcess;
	output: () => string;
	/** The app's source file, in the workspace. */
	file: string;
	/** The line of the file holding text. */
	line(text: string): number;
}

export function started(command: string, args: string[], cwd: string, file: string, env: NodeJS.ProcessEnv = {}): App {
	const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
	let output = "";
	child.stdout?.on("data", (chunk) => {
		output += chunk;
	});
	child.stderr?.on("data", (chunk) => {
		output += chunk;
	});
	const lines = readFileSync(file, "utf8").split("\n");
	return {
		process: child,
		output: () => output,
		file,
		line: (text) => {
			const index = lines.findIndex((line) => line.includes(text));
			if (index === -1) throw new Error(`${file} has no line with ${text}`);
			return index + 1;
		},
	};
}

export async function printed(app: App, text: string, ms = 30_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!app.output().includes(text)) {
		if (Date.now() > deadline) throw new Error(`the app has not printed ${text}: ${app.output().slice(-2000)}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** The last order the app priced. */
export function lastOrder(app: App): number {
	const orders = [...app.output().matchAll(/order (\d+) total/g)];
	return Number(orders.at(-1)?.[1] ?? 0);
}

export function stop(app: App): void {
	app.process.kill("SIGKILL");
}

/** The environment a run gives its command, with Castro's Python hook, meeting the editor server's debugger. */
export function runEnvironment(debugDir: string): NodeJS.ProcessEnv {
	return withDebuggerHooks({}, "", { hook: join(inject("castroPackage"), "debugger", "python"), meeting: debugDir });
}

export const hits = (probe?: string) => (event: DebugEvent) =>
	event.kind === "hit" && (!probe || event.probe === probe);

/** The Node app as a run's command runs it: under a shell, with its inspector on a free port once it opens. */
export function nodeRunApp(home: string): App {
	const dir = join(home, "app");
	cpSync(join(FIXTURES, "node"), dir, { recursive: true });
	const file = join(realpathSync(dir), "orders.js");
	// `; true` keeps the shell from becoming Node, so Node runs below it, as below a run's command.
	return started("/bin/sh", ["-c", `'${inject("nodeProgram")}' '${file}'; true`], dir, file, {
		NODE_OPTIONS: "--inspect-port=0",
	});
}

/**
 * A stand-in for a run: its folder's record, as the run wrapper writes it, with a process of the test's own as its
 * wrapper, and its command, a shell that runs the app, as script's child runs a run's command.
 */
export class FakeRun {
	readonly dir: string;
	readonly #wrapper: ChildProcess;
	readonly #launch: (home: string) => App;
	#generation = 0;
	app: App | undefined;

	/** A run of the Node app, unless launch starts another. */
	constructor(home: string, launch: (home: string) => App = nodeRunApp) {
		this.dir = join(home, ".castro", "runs", "place", "npm_orders-0000");
		mkdirSync(this.dir, { recursive: true });
		this.#wrapper = spawn("/bin/sleep", ["600"], { stdio: "ignore" });
		this.#launch = launch;
	}

	/** Starts the app again, as a restart does, under a new shell. */
	start(home: string): App {
		if (this.app) stop(this.app);
		const app = this.#launch(home);
		this.app = app;
		this.#generation += 1;
		writeFileSync(
			join(this.dir, "run.json"),
			JSON.stringify({
				name: "npm:orders",
				command: "orders",
				cwd: dirname(app.file),
				wrapper: this.#wrapper.pid,
				pid: app.process.pid,
				generation: this.#generation,
				state: "running",
				started: Date.now(),
				request: { id: String(this.#generation), action: "start", by: "agent" },
				log: join(this.dir, "output.log"),
			}),
		);
		return app;
	}

	close(): void {
		if (this.app) stop(this.app);
		this.#wrapper.kill();
	}
}

export interface CommandRun {
	output: string;
	code: number | null;
	followed: RunFollowed;
}

/**
 * Runs a command under the debugger as the debug tool's run does: with the environment the editor server gives, the
 * editor server told of its process as it starts and of its end once it ended. stopped stops it on the debugger's word.
 */
export async function underDebugger(agent: DebugAgent, command: string, cwd: string): Promise<CommandRun> {
	const prepared = await agent.debug<{ id: string; env: Record<string, string>; problem?: string }>({
		action: "run",
		command,
		cwd,
	});
	expect(prepared.problem).toBeUndefined();
	const node = inject("nodeProgram");
	const child = spawn("/bin/sh", ["-c", command], {
		cwd,
		env: { ...process.env, PATH: `${dirname(node)}:${process.env.PATH}`, ...prepared.env },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let output = "";
	child.stdout?.on("data", (chunk) => {
		output += chunk;
	});
	child.stderr?.on("data", (chunk) => {
		output += chunk;
	});
	const ended = new Promise<number | null>((resolve) => child.on("exit", resolve));
	await agent.debug({ action: "run-started", id: prepared.id, pid: child.pid });
	const stopping = setInterval(() => {
		if (agent.events.some((event) => event.kind === "run-stopped" && event.run === prepared.id)) child.kill();
	}, 100);
	const killer = setTimeout(() => child.kill("SIGKILL"), 150_000);
	const code = await ended;
	clearInterval(stopping);
	clearTimeout(killer);
	const followed = await agent.debug<RunFollowed>({ action: "run-ended", id: prepared.id });
	return { output, code, followed };
}

/** A fixture's folder in the workspace, built with build when it needs building, and a probe on a line of its file. */
export async function probed(
	editorServer: { home: string },
	agent: DebugAgent,
	fixture: string,
	file: string,
	text: string,
	build?: string[],
): Promise<string> {
	const dir = join(editorServer.home, fixture);
	cpSync(join(FIXTURES, fixture), dir, { recursive: true });
	const real = realpathSync(dir);
	if (build) {
		const built = spawnSync(build[0] ?? "", build.slice(1), { cwd: real, encoding: "utf8" });
		expect(built.status, built.stdout + built.stderr).toBe(0);
	}
	const path = join(real, file);
	const line =
		readFileSync(path, "utf8")
			.split("\n")
			.findIndex((each) => each.includes(text)) + 1;
	await agent.debug({ action: "probe", path, line, text });
	return real;
}

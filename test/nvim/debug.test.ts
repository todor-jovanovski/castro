// The debugger in the editor server (docs/phase-4-plan.md's steps 2, 3 and 6), driven as the agent drives it, through its
// EditorLink, against real apps: a Node app through js-debug and a .NET app through netcoredbg, each attached by its
// process id, as the debug tool attaches to a process, and Python, Go and Rust apps' runs through debugpy, Delve and
// CodeLLDB; and tests run under the debugger, as the debug tool's run runs them, with node --test, Vitest, dotnet test
// on VSTest and on Microsoft.Testing.Platform, Python's unittest, go test and cargo test.
// Delve and CodeLLDB attach through macOS's debugserver, which asks for your password unless developer tools access is
// on, as on GitHub's Macs, so their tests run only where it is.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildSync } from "esbuild";
import { describe, expect, inject } from "vitest";
import type { DebugEvent, DebugList, DebugMark, RunFollowed } from "../../src/agent/debug-format.ts";
import { EditorToolError } from "../../src/agent/editor-link.ts";
import {
	browserFolder,
	connectBrowser,
	ensureBrowser,
	liveRecord,
	profileContext,
	releaseBrowser,
	restartBrowser,
} from "../../src/browser/browser.ts";
import { installedChrome } from "../../src/browser/chrome.ts";
import { sourceMapping } from "../../src/browser/web-root.ts";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { withDebuggerHooks } from "../../src/runs/wrapper.ts";
import { serveFolder } from "../support/static-server.ts";
import { type DebugAgent, test } from "./debug-agent.ts";

// A first run installs js-debug and netcoredbg from their pinned releases, and builds the .NET app.
const SLOW = { timeout: 240_000 };
const FIXTURES = join(import.meta.dirname, "..", "fixtures", "debug");

interface App {
	process: ChildProcess;
	output: () => string;
	/** The app's source file, in the workspace. */
	file: string;
	/** The line of the file holding text. */
	line(text: string): number;
}

function started(command: string, args: string[], cwd: string, file: string, env: NodeJS.ProcessEnv = {}): App {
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

async function printed(app: App, text: string, ms = 30_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!app.output().includes(text)) {
		if (Date.now() > deadline) throw new Error(`the app has not printed ${text}: ${app.output().slice(-2000)}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** The last order the app priced. */
function lastOrder(app: App): number {
	const orders = [...app.output().matchAll(/order (\d+) total/g)];
	return Number(orders.at(-1)?.[1] ?? 0);
}

/** The Node app, in the workspace, with its inspector on a free port once it opens, as a run's Node has it. */
function nodeApp(home: string): App {
	const dir = join(home, "app");
	cpSync(join(FIXTURES, "node"), dir, { recursive: true });
	const file = join(realpathSync(dir), "orders.js");
	return started(inject("nodeProgram"), [file], dir, file, { NODE_OPTIONS: "--inspect-port=0" });
}

function stop(app: App): void {
	app.process.kill("SIGKILL");
}

/** A Python new enough for debugpy, 3.10 or later, from the PATH. */
function pythonProgram(): string {
	for (const name of ["python3", "python3.15", "python3.14", "python3.13", "python3.12", "python3.11", "python3.10"]) {
		const found = spawnSync(name, ["-c", "import sys; print(sys.executable if sys.version_info >= (3, 10) else '')"], {
			encoding: "utf8",
		});
		const path = found.stdout?.trim();
		if (found.status === 0 && path) return path;
	}
	throw new Error("The Python debugger's tests need Python 3.10 or later on the PATH");
}

/** Whether macOS lets a debugger attach without asking, as Delve and CodeLLDB need for their tests. */
const developerTools =
	spawnSync("/usr/sbin/DevToolsSecurity", ["-status"], { encoding: "utf8" }).stdout?.includes("enabled") ?? false;
const installed = (program: string, args: string[]) => spawnSync(program, args).status === 0;

/** A fixture's folder in the workspace, built with build, by its real path. */
function built(home: string, fixture: string, build: string[]): string {
	const dir = join(home, fixture);
	cpSync(join(FIXTURES, fixture), dir, { recursive: true });
	const real = realpathSync(dir);
	const result = spawnSync(build[0] ?? "", build.slice(1), { cwd: real, encoding: "utf8" });
	expect(result.status, result.stdout + result.stderr).toBe(0);
	return real;
}

/** The environment a run gives its command, with Castro's Python hook, meeting the editor server's debugger. */
function runEnvironment(debugDir: string): NodeJS.ProcessEnv {
	return withDebuggerHooks({}, "", { hook: join(inject("castroPackage"), "debugger", "python"), meeting: debugDir });
}

const hits = (probe?: string) => (event: DebugEvent) => event.kind === "hit" && (!probe || event.probe === probe);

describe("the debugger, on a Node app", () => {
	test(
		"attaches by process id, probes a line, records its locals, and takes the probe off after its hits",
		SLOW,
		async ({ editorServer, agent }) => {
			const app = nodeApp(editorServer.home);
			try {
				await printed(app, "order 1 ");
				const attached = await agent.debug<{ attachment: { targets: { kind: string; state: string }[] } }>({
					action: "attach",
					pid: app.process.pid,
				});
				expect(attached.attachment.targets, agent.diagnosis()).toEqual([
					expect.objectContaining({ kind: "node", state: "attached" }),
				]);
				const text = "const discount = order.id % 3 === 0 ? 0.1 : 0;";
				const set = await agent.debug<{ mark: DebugMark }>({
					action: "probe",
					path: app.file,
					line: app.line(text),
					text,
					hits: 2,
				});
				// The app runs the line ten times a second, so its hits may come before the probe's answer, which waits for the
				// adapters.
				expect(set.mark).toMatchObject({ id: "p1", kind: "probe", count: 2 });
				const found = await agent.until(hits("p1"), 2);
				const [first, second] = found as Extract<DebugEvent, { kind: "hit" }>[];
				expect(first).toMatchObject({ number: 1, last: false, place: { line: app.line(text) } });
				expect(second).toMatchObject({ number: 2, last: true });
				const order = first?.values.find((value) => value.name === "order");
				expect(order?.children?.map((child) => child.name)).toEqual(
					expect.arrayContaining(["id", "customer", "lines", "meta"]),
				);
				expect(first?.values.find((value) => value.name === "sum")).toBeDefined();
				expect(first?.frames[0]).toMatchObject({ name: expect.stringContaining("total"), line: app.line(text) });
				// It went on at once, and the probe is gone after its hits.
				const before = app.output().length;
				await new Promise((resolve) => setTimeout(resolve, 500));
				expect(app.output().length).toBeGreaterThan(before);
				const list = await agent.debug<DebugList>({ action: "list" });
				expect(list.marks).toEqual([]);
				expect(list.attachments).toEqual([expect.objectContaining({ name: `process ${app.process.pid}` })]);
			} finally {
				stop(app);
			}
		},
	);

	test(
		"records expressions where a condition holds, and refuses a line that does not hold the text given",
		SLOW,
		async ({ editorServer, agent }) => {
			const app = nodeApp(editorServer.home);
			try {
				await printed(app, "order 1 ");
				await agent.debug({ action: "attach", pid: app.process.pid });
				const text = "return sum * (1 - discount);";
				await expect(
					agent.debug({ action: "probe", path: app.file, line: 1, text: "no such line in the file" }),
				).rejects.toThrow(EditorToolError);
				const set = await agent.debug<{ mark: DebugMark; note?: string }>({
					action: "probe",
					path: app.file,
					line: 1,
					text,
					expressions: ["order.customer", "sum * 2"],
					condition: "order.id % 2 === 0",
					hits: 2,
				});
				expect(set.note).toContain(`line ${app.line(text)}`);
				const found = (await agent.until(hits(set.mark.id), 2)) as Extract<DebugEvent, { kind: "hit" }>[];
				for (const hit of found) {
					expect(hit.values.map((value) => value.name)).toEqual(["order.customer", "sum * 2"]);
					const customer = Number(/customer-(\d+)/.exec(hit.values[0]?.value ?? "")?.[1]);
					expect(customer % 2).toBe(0);
				}
			} finally {
				stop(app);
			}
		},
	);

	test(
		"fails an attach at once, saying why, when the debugger's server never listens",
		SLOW,
		async ({ editorServer, editor, agent }) => {
			const app = nodeApp(editorServer.home);
			try {
				await printed(app, "order 1 ");
				// js-debug's server as one too slow to start: nothing listens on its port, and nvim-dap stops trying soon.
				await editor.request("nvim_exec_lua", [
					"require('dap').adapters['pwa-node'] = { type = 'server', host = '127.0.0.1', port = 1, options = { max_retries = 2 } }",
					[],
				]);
				const started = Date.now();
				const attached = await agent.debug<{
					attachment: { targets: { kind: string; state: string; error?: string }[] };
				}>({ action: "attach", pid: app.process.pid });
				expect(attached.attachment.targets).toEqual([
					expect.objectContaining({
						kind: "node",
						state: "failed",
						error: expect.stringContaining("the debugger's server did not start listening"),
					}),
				]);
				expect(Date.now() - started).toBeLessThan(20_000);
			} finally {
				stop(app);
			}
		},
	);

	test(
		"finds a probe's line again by its text when its file is read again from disk, and goes on recording",
		SLOW,
		async ({ editorServer, editor, agent }) => {
			const app = nodeApp(editorServer.home);
			try {
				await printed(app, "order 1 ");
				await agent.debug({ action: "attach", pid: app.process.pid });
				const text = "return sum * (1 - discount);";
				const line = app.line(text);
				await agent.debug({ action: "probe", path: app.file, line, text, condition: "order.id % 2 === 0", hits: 100 });
				await agent.until(hits("p1"));
				// Set in the Node process's session alone, as js-debug's root session runs no code of its own.
				expect((await agent.debug<DebugList>({ action: "list" })).marks[0], agent.diagnosis()).toMatchObject({
					sessions: 1,
					verified: 1,
					pending: 0,
				});
				const readAgain = () => editor.request("nvim_exec_lua", ["vim.cmd.checktime(vim.fn.bufnr(...))", [app.file]]);
				const place = async () => (await agent.debug<DebugList>({ action: "list" })).marks[0]?.place;
				// Touched, as a checkout that writes the same text does: read again, the probe on its line, still hit.
				utimesSync(app.file, new Date(), new Date(Date.now() + 5_000));
				await readAgain();
				await new Promise((resolve) => setTimeout(resolve, 500));
				expect(await place()).toMatchObject({ line, text });
				const seen = agent.events.length;
				await agent.until((event) => event.kind === "hit" && agent.events.indexOf(event) >= seen);
				// Two lines written above it on disk: it moves down with its text.
				writeFileSync(app.file, `// one\n// two\n${readFileSync(app.file, "utf8")}`);
				utimesSync(app.file, new Date(), new Date(Date.now() + 10_000));
				await readAgain();
				await new Promise((resolve) => setTimeout(resolve, 500));
				expect(await place()).toMatchObject({ line: line + 2, text });
			} finally {
				stop(app);
			}
		},
	);

	test("pauses the app, inspects it, steps over a line and lets it go on", SLOW, async ({ editorServer, agent }) => {
		const app = nodeApp(editorServer.home);
		try {
			await printed(app, "order 1 ");
			await agent.debug({ action: "attach", pid: app.process.pid });
			const text = "const sum = order.lines.reduce((a, b) => a + b, 0);";
			const set = await agent.debug<{ mark: DebugMark }>({
				action: "break",
				path: app.file,
				line: app.line(text),
				text,
			});
			expect(set.mark).toMatchObject({ id: "b1", kind: "pause" });
			const [paused] = await agent.until((event) => event.kind === "paused");
			expect(paused).toMatchObject({ pause: "b1", place: { line: app.line(text) } });
			const printedWhilePaused = app.output().length;
			const inspected = await agent.debug<{ values: { name: string; value: string }[] }>({
				action: "inspect",
				expressions: ["order.id >= 0"],
			});
			expect(inspected.values).toEqual([expect.objectContaining({ name: "order.id >= 0", value: "true" })]);
			const stepped = await agent.debug<{ stopped: Extract<DebugEvent, { kind: "paused" }> }>({
				action: "step",
				how: "over",
			});
			expect(stepped.stopped.place.line).toBe(app.line("const discount ="));
			expect(stepped.stopped.values.map((value) => value.name)).toContain("sum");
			expect(app.output().length).toBe(printedWhilePaused);
			await agent.debug({ action: "remove", id: "b1" });
			await agent.debug({ action: "continue" });
			await printed(app, `order ${lastOrder(app) + 2} `);
		} finally {
			stop(app);
		}
	});

	test(
		"stops for your breakpoint on a probed line after recording the probe's hit, and lets the agent look",
		SLOW,
		async ({ editorServer, editor, agent }) => {
			const app = nodeApp(editorServer.home);
			try {
				await printed(app, "order 1 ");
				const text = "const sum = order.lines.reduce((a, b) => a + b, 0);";
				// Your breakpoint, with a condition, set in the editor before the debugger attaches.
				await editor.request("nvim_exec_lua", [
					"local file, line = ... local buffer = vim.fn.bufadd(file) vim.fn.bufload(buffer) require('dap.breakpoints').set({ condition = 'order.id % 2 === 1' }, buffer, line)",
					[app.file, app.line(text)],
				]);
				await agent.debug({ action: "attach", pid: app.process.pid });
				await agent.debug({ action: "probe", path: app.file, line: app.line(text), text, hits: 3 });
				await agent.until(hits("p1"));
				const deadline = Date.now() + 20_000;
				let yours: DebugList["stops"][number] | undefined;
				while (!yours) {
					const list = await agent.debug<DebugList>({ action: "list" });
					yours = list.stops.find((each) => each.reason === "yours");
					if (!yours && Date.now() > deadline) throw new Error(`not stopped for you: ${JSON.stringify(list)}`);
					await new Promise((resolve) => setTimeout(resolve, 200));
				}
				expect(yours).toMatchObject({ place: { line: app.line(text) } });
				// Until nvim-dap has a stop's stack, its frames are the last stop's, or none; the agent never takes them.
				await editor.request("nvim_exec_lua", [
					"local function stale(session) if session.stopped_thread_id then session.current_frame = { id = -1, name = 'stale', line = 1, source = { path = '/stale.js' } } session.threads[session.stopped_thread_id].frames = { session.current_frame } end for _, child in pairs(session.children or {}) do stale(child) end end for _, session in pairs(require('dap').sessions()) do stale(session) end",
					[],
				]);
				const listed = await agent.debug<DebugList>({ action: "list" });
				expect(listed.stops).toEqual([
					expect.objectContaining({
						reason: "yours",
						place: expect.objectContaining({ path: app.file, line: app.line(text) }),
					}),
				]);
				// Your condition held where the app stopped, and the probe recorded that hit too.
				const inspected = await agent.debug<{ values: { name: string; value: string }[] }>({
					action: "inspect",
					expressions: ["order.id % 2"],
				});
				expect(inspected.values[0]).toMatchObject({ value: "1" });
				await editor.request("nvim_exec_lua", ["require('dap').clear_breakpoints() require('dap').continue()", []]);
				await printed(app, `order ${lastOrder(app) + 2} `);
			} finally {
				stop(app);
			}
		},
	);

	test("records exceptions as they are thrown, and the app goes on", SLOW, async ({ editorServer, agent }) => {
		const app = nodeApp(editorServer.home);
		try {
			await printed(app, "order 1 ");
			await agent.debug({ action: "attach", pid: app.process.pid });
			await agent.debug({ action: "exceptions", mode: "thrown", hits: 1 });
			const [recorded] = await agent.until((event) => event.kind === "exception");
			expect(recorded).toMatchObject({
				kind: "exception",
				last: true,
				exception: { message: expect.stringContaining("has no customer"), unhandled: false },
				place: { line: app.line("throw new Error") },
			});
			const count = app.output().length;
			await new Promise((resolve) => setTimeout(resolve, 500));
			expect(app.output().length).toBeGreaterThan(count);
		} finally {
			stop(app);
		}
	});
});

/** The Node app as a run's command runs it: under a shell, with its inspector on a free port once it opens. */
function nodeRunApp(home: string): App {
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
class FakeRun {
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

/** The js-debug servers an editor server started, which nvim-dap starts in sessions of their own. */
function jsDebugServers(editorServerPid: number): number[] {
	const listed = spawnSync("/bin/ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" }).stdout;
	return listed.split("\n").flatMap((line) => {
		const [, pid, ppid, args] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
		return Number(ppid) === editorServerPid && args?.includes("dapDebugServer.js") ? [Number(pid)] : [];
	});
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function gone(pids: number[], ms = 5000): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (pids.some(alive)) {
		if (Date.now() > deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return true;
}

describe("the debugger, as its editor server ends", () => {
	for (const [how, end] of [
		["exits", (editor: EditorConnection) => editor.notify("nvim_command", ["qall!"])],
		["is killed", (_: EditorConnection, kill: () => void) => kill()],
	] as const) {
		test(
			`ends js-debug's server when the editor server ${how}, and leaves the app running`,
			SLOW,
			async ({ editorServer, editor, agent }) => {
				const app = nodeApp(editorServer.home);
				try {
					await printed(app, "order 1 ");
					await agent.debug({ action: "attach", pid: app.process.pid });
					const servers = jsDebugServers(editorServer.pid);
					expect(servers.length).toBeGreaterThan(0);
					await end(editor, () => editorServer.kill());
					await editorServer.exited;
					expect(await gone(servers), `js-debug's servers ${servers.join(", ")} outlived the editor server`).toBe(true);
					const before = lastOrder(app);
					await new Promise((resolve) => setTimeout(resolve, 500));
					expect(lastOrder(app)).toBeGreaterThan(before);
				} finally {
					stop(app);
				}
			},
		);
	}
});

describe("the debugger, on a run", () => {
	test(
		"follows the run across its restarts, attaching to its new process with the same probes",
		SLOW,
		async ({ editorServer, agent }) => {
			const run = new FakeRun(editorServer.home);
			try {
				const first = run.start(editorServer.home);
				await printed(first, "order 1 ");
				const attached = await agent.debug<{ attachment: { targets: { kind: string; state: string }[] } }>({
					action: "attach",
					run: { name: "npm:orders", dir: run.dir },
				});
				expect(attached.attachment.targets, agent.diagnosis()).toEqual([
					expect.objectContaining({ kind: "node", state: "attached" }),
				]);
				const text = "const discount = order.id % 3 === 0 ? 0.1 : 0;";
				// Hits enough to outlast the restart, at about ten a second.
				await agent.debug({ action: "probe", path: first.file, line: first.line(text), text, hits: 500 });
				const [before] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
				const second = run.start(editorServer.home);
				await printed(second, "order 1 ");
				const [after] = await agent.until(
					(event) => event.kind === "hit" && event.probe === "p1" && event.app !== before?.app,
				);
				expect(after).toMatchObject({ app: expect.stringMatching(/^npm:orders, process \d+$/) });
				const list = await agent.debug<DebugList>({ action: "list" });
				expect(list.attachments[0]?.targets).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ pid: expect.any(Number), kind: "node", state: "attached" }),
					]),
				);
			} finally {
				run.close();
			}
		},
	);

	test(
		"keeps a probe on its line as the file changes in the editor server, and says when the line is gone",
		SLOW,
		async ({ editorServer, editor, agent }) => {
			const dir = join(editorServer.home, "app");
			cpSync(join(FIXTURES, "node"), dir, { recursive: true });
			const file = join(realpathSync(dir), "orders.js");
			const lines = readFileSync(file, "utf8").split("\n");
			const text = "return sum * (1 - discount);";
			const line = lines.findIndex((each) => each.includes(text)) + 1;
			const set = await agent.debug<{ mark: DebugMark }>({ action: "probe", path: file, line, text });
			expect(set.mark).toMatchObject({ sessions: 0, place: { line } });
			// Two lines added above it, as an edit through the editor server adds them.
			await editor.request("nvim_exec_lua", [
				"local buffer = vim.fn.bufnr(...) vim.api.nvim_buf_set_lines(buffer, 0, 0, false, { '// one', '// two' })",
				[file],
			]);
			let list = await agent.debug<DebugList>({ action: "list" });
			expect(list.marks[0]?.place.line).toBe(line + 2);
			await editor.request("nvim_exec_lua", [
				"local buffer, line = ... vim.api.nvim_buf_set_lines(buffer, line - 1, line, false, {})",
				[await editor.request("nvim_exec_lua", ["return vim.fn.bufnr(...)", [file]]), line + 2],
			]);
			const [gone] = await agent.until((event) => event.kind === "gone");
			expect(gone).toMatchObject({ mark: "p1", why: "its line was deleted" });
			list = await agent.debug<DebugList>({ action: "list" });
			expect(list.marks[0]?.gone).toBe("its line was deleted");
		},
	);
});

describe("the debugger, on a Python app", () => {
	test("takes the workers multiprocessing and pytest-xdist give their code with -c, and leaves out other such code", async ({
		editor,
	}) => {
		const isPython = (args: string) =>
			editor.request<boolean>("nvim_exec_lua", ["return require('castro.debug_targets').is_python(...)", [args]]);
		// uvicorn's --reload and --workers run the server in multiprocessing's spawned worker.
		expect(
			await isPython(
				"/usr/bin/python3 -c from multiprocessing.spawn import spawn_main; spawn_main(tracker_fd=5, pipe_handle=7) --multiprocessing-fork",
			),
		).toBe(true);
		expect(await isPython("/app/.venv/bin/python -c import sys;exec(eval(sys.stdin.readline()))")).toBe(true);
		expect(await isPython("/app/.venv/bin/python /app/.venv/bin/uvicorn app:app --reload")).toBe(true);
		expect(await isPython("python3 -c from multiprocessing.resource_tracker import main;main(5)")).toBe(false);
		expect(await isPython("python3 -c import sys; print(sys.prefix)")).toBe(false);
		expect(await isPython("python3 -m pip install orders")).toBe(false);
	});

	test(
		"attaches to a run's Python process as it runs, probes a line where a condition holds, records an exception, and detaches and attaches again",
		SLOW,
		async ({ editorServer, agent }) => {
			const python = pythonProgram();
			const run = new FakeRun(editorServer.home, (home) => {
				const dir = join(home, "python-app");
				cpSync(join(FIXTURES, "python"), dir, { recursive: true });
				const file = join(realpathSync(dir), "orders.py");
				// `; true` keeps the shell from becoming Python, so Python runs below it, as below a run's command.
				return started(
					"/bin/sh",
					["-c", `'${python}' '${file}'; true`],
					dir,
					file,
					runEnvironment(editorServer.debugDir),
				);
			});
			try {
				const app = run.start(editorServer.home);
				await printed(app, "order 1 ");
				const attach = () =>
					agent.debug<{ attachment: { targets: { kind: string; state: string; error?: string }[] } }>({
						action: "attach",
						run: { name: "python:orders", dir: run.dir },
					});
				expect((await attach()).attachment.targets).toEqual([
					expect.objectContaining({ kind: "python", state: "attached" }),
				]);
				const text = 'discount = 0.1 if order["id"] % 3 == 0 else 0';
				await agent.debug({
					action: "probe",
					path: app.file,
					line: app.line(text),
					text,
					condition: 'order["id"] % 2 == 0',
					hits: 2,
				});
				const found = (await agent.until(hits("p1"), 2)) as Extract<DebugEvent, { kind: "hit" }>[];
				for (const hit of found) {
					const order = hit.values.find((value) => value.name === "order");
					expect(order?.children?.map((child) => child.name)).toEqual(
						expect.arrayContaining(["'id'", "'customer'", "'lines'"]),
					);
					const id = Number(order?.children?.find((child) => child.name === "'id'")?.value);
					expect(id % 2).toBe(0);
					expect(hit.values.find((value) => value.name === "amount")).toBeDefined();
					expect(hit.frames[0]).toMatchObject({ name: "total", line: app.line(text) });
				}
				await agent.debug({ action: "exceptions", mode: "thrown", hits: 1 });
				const [exception] = await agent.until((event) => event.kind === "exception");
				expect(exception).toMatchObject({
					exception: { type: expect.stringContaining("ValueError"), unhandled: false },
					place: { line: app.line('raise ValueError("order %d has no customer"') },
				});
				// Detached, the app runs on, and attaching again finds its debugpy listening still.
				const detached = await agent.debug<{ detached: string[] }>({ action: "detach", run: { dir: run.dir } });
				expect(detached.detached).toEqual(["python:orders"]);
				const before = lastOrder(app);
				await new Promise((resolve) => setTimeout(resolve, 500));
				expect(lastOrder(app)).toBeGreaterThan(before);
				expect((await attach()).attachment.targets).toEqual([
					expect.objectContaining({ kind: "python", state: "attached" }),
				]);
			} finally {
				run.close();
			}
		},
	);
});

for (const language of [
	{
		name: "Go",
		kind: "go",
		ready: installed("go", ["version"]),
		fixture: "go",
		// As a debug build is built, without optimizations, so Delve reads every variable.
		build: ["go", "build", "-gcflags=all=-N -l", "-o", "orders", "."],
		program: "orders",
		file: "orders.go",
		text: "discount = 0.1",
		order: ["ID", "Customer", "Lines"],
		frame: "main.Total",
		test: "go test ./...",
	},
	{
		name: "Rust",
		kind: "native",
		ready: installed("cargo", ["--version"]),
		fixture: "rust",
		build: ["cargo", "build", "-q"],
		program: "target/debug/orders",
		file: "src/main.rs",
		text: "let discount = if order.id % 3 == 0 { 0.1 } else { 0.0 };",
		order: ["id", "customer", "lines"],
		frame: "orders::total",
		test: "cargo test -q",
	},
] as const) {
	describe.runIf(developerTools && language.ready)(`the debugger, on ${language.name}`, () => {
		test(
			`attaches to a run's ${language.name} program as it runs, probes a line, and leaves it running as it detaches`,
			SLOW,
			async ({ editorServer, agent }) => {
				const dir = built(editorServer.home, language.fixture, [...language.build]);
				const file = join(dir, language.file);
				const run = new FakeRun(editorServer.home, () =>
					started("/bin/sh", ["-c", `'${join(dir, language.program)}'; true`], dir, file),
				);
				try {
					const app = run.start(editorServer.home);
					await printed(app, "order 1 ");
					const attached = await agent.debug<{ attachment: { targets: { kind: string; state: string }[] } }>({
						action: "attach",
						run: { name: "orders", dir: run.dir },
					});
					expect(attached.attachment.targets, agent.diagnosis()).toEqual([
						expect.objectContaining({ kind: language.kind, state: "attached" }),
					]);
					await agent.debug({
						action: "probe",
						path: file,
						line: app.line(language.text),
						text: language.text,
						hits: 2,
					});
					const found = (await agent.until(hits("p1"), 2)) as Extract<DebugEvent, { kind: "hit" }>[];
					for (const hit of found) {
						const order = hit.values.find((value) => value.name === "order");
						expect(order?.children?.map((child) => child.name)).toEqual(expect.arrayContaining([...language.order]));
						expect(hit.values.find((value) => value.name === "amount")).toBeDefined();
						expect(hit.frames[0]).toMatchObject({ name: expect.stringContaining(language.frame) });
					}
					const detached = await agent.debug<{ detached: string[] }>({ action: "detach", run: { dir: run.dir } });
					expect(detached.detached).toEqual(["orders"]);
					const before = lastOrder(app);
					await new Promise((resolve) => setTimeout(resolve, 500));
					expect(lastOrder(app)).toBeGreaterThan(before);
				} finally {
					run.close();
				}
			},
		);

		test(
			`${language.test}: each test program starts stopped, and the debugger records the probe's hit`,
			SLOW,
			async ({ editorServer, agent }) => {
				const text = language.kind === "go" ? "discount := 0.0" : language.text;
				const cwd = await probed(editorServer, agent, language.fixture, language.file, text);
				const run = await underDebugger(agent, language.test, cwd);
				expect(run.followed.processes, `${run.output}\n${agent.diagnosis()}`).toEqual([
					expect.objectContaining({ kind: language.kind, attached: true }),
				]);
				expect(run.code, run.output).toBe(0);
				expect(run.output).not.toContain("[castro]");
				const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
				expect(hit?.values.find((value) => value.name === "amount")?.value).toContain("7");
			},
		);
	});
}

describe("the debugger, on a .NET app", () => {
	test("attaches to the app's process, probes a line and records its locals", SLOW, async ({ editorServer, agent }) => {
		const dir = join(editorServer.home, "dotnet-app");
		cpSync(join(FIXTURES, "dotnet"), dir, { recursive: true });
		const real = realpathSync(dir);
		const build = spawnSync("dotnet", ["build", "-o", join(real, "out"), "-v", "q"], {
			cwd: real,
			encoding: "utf8",
		});
		expect(build.status, build.stdout + build.stderr).toBe(0);
		const file = join(real, "Program.cs");
		const app = started("dotnet", [join(real, "out", "Orders.dll")], real, file);
		try {
			await printed(app, "order 1 ");
			const attached = await agent.debug<{
				attachment: { targets: { kind: string; state: string; error?: string }[] };
			}>({
				action: "attach",
				pid: app.process.pid,
			});
			expect(attached.attachment.targets, agent.diagnosis()).toEqual([
				expect.objectContaining({ kind: "dotnet", state: "attached" }),
			]);
			const text = "var discount = order.Id % 3 == 0 ? 0.1m : 0m;";
			await agent.debug({ action: "probe", path: file, line: app.line(text), text, hits: 1 });
			const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
			const order = hit?.values.find((value) => value.name === "order");
			expect(order?.children?.map((child) => child.name)).toEqual(expect.arrayContaining(["Id", "Customer", "Lines"]));
			expect(order?.children?.map((child) => child.name)).not.toContain("EqualityContract");
			expect(hit?.frames[0]).toMatchObject({ name: expect.stringContaining("Total"), line: app.line(text) });
			await agent.debug({ action: "exceptions", mode: "thrown", hits: 1 });
			const [exception] = await agent.until((event) => event.kind === "exception");
			expect(exception).toMatchObject({
				exception: { type: expect.stringContaining("InvalidOperationException"), unhandled: false },
			});
		} finally {
			stop(app);
		}
	});
});

interface CommandRun {
	output: string;
	code: number | null;
	followed: RunFollowed;
}

/**
 * Runs a command under the debugger as the debug tool's run does: with the environment the editor server gives, the
 * editor server told of its process as it starts and of its end once it ended. stopped stops it on the debugger's word.
 */
async function underDebugger(agent: DebugAgent, command: string, cwd: string): Promise<CommandRun> {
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
async function probed(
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

describe("the debugger, on the project's browser", () => {
	test(
		"probes the front end's TypeScript through its source maps, and follows the browser as it starts again",
		SLOW,
		async ({ editorServer, agent }) => {
			// The front end in a folder of its own, served as a dev server serves it, its TypeScript bundled with a source map.
			const web = join(realpathSync(editorServer.home), "web");
			cpSync(join(FIXTURES, "web"), web, { recursive: true });
			buildSync({
				entryPoints: [join(web, "src", "cart.ts")],
				bundle: true,
				sourcemap: true,
				outfile: join(web, "dist", "cart.js"),
				logLevel: "silent",
			});
			const server = await serveFolder(web);
			const folder = browserFolder(join(editorServer.home, "project"));
			const chrome = async () => {
				const installed = installedChrome();
				if (!installed) throw new Error("The browser's tests need Google Chrome installed");
				return installed;
			};
			const record = await ensureBrowser(folder, chrome);
			let browser = await connectBrowser(record);
			try {
				const page = profileContext(browser).pages()[0] ?? (await profileContext(browser).newPage());
				await page.goto(server.url);
				const mapping = await sourceMapping(realpathSync(editorServer.home));
				expect(mapping.webRoot).toBe(web);
				const attached = await agent.debug<{ attachment: { targets: { kind: string; state: string }[] } }>({
					action: "attach",
					browser: {
						dir: folder.dir,
						record: folder.record,
						webRoot: mapping.webRoot,
						sourceMapPathOverrides: mapping.sourceMapPathOverrides,
					},
				});
				expect(attached.attachment.targets, agent.diagnosis()).toEqual([
					expect.objectContaining({ pid: record.pid, kind: "browser", state: "attached" }),
				]);
				const file = join(web, "src", "cart.ts");
				const text = "const sum = lines.reduce((all, line) => all + line.price * line.quantity, 0);";
				await agent.debug({ action: "probe", path: file, line: lineOf(file, text), text, hits: 500 });
				const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
				expect(hit).toMatchObject({
					app: expect.stringMatching(/^the browser, process \d+/),
					frames: expect.arrayContaining([
						expect.objectContaining({ name: expect.stringContaining("total"), path: file }),
					]),
				});
				expect(JSON.stringify(hit?.values)).toContain("tea");

				// Shown or hidden, the browser starts again, and the debugger attaches to the new Chrome with the probe.
				const restarted = await restartBrowser(folder, browser, false, chrome);
				browser = restarted.browser;
				expect(restarted.record.pid).not.toBe(record.pid);
				const [after] = await agent.until(
					(event) =>
						event.kind === "hit" && event.probe === "p1" && event.app.includes(`process ${restarted.record.pid}`),
				);
				expect(after).toMatchObject({ frames: expect.arrayContaining([expect.objectContaining({ path: file })]) });
				// Detaching leaves the browser running, with its page.
				const detached = await agent.debug<{ detached: string[] }>({ action: "detach", browser: { dir: folder.dir } });
				expect(detached.detached).toEqual(["the browser"]);
				await new Promise((resolve) => setTimeout(resolve, 1000));
				expect(liveRecord(folder)?.pid).toBe(restarted.record.pid);
				expect(await profileContext(browser).pages()[0]?.title()).toBe("Cart");
			} finally {
				await browser.close().catch(() => undefined);
				releaseBrowser(folder);
				server.close();
			}
		},
	);
});

describe("tests under the debugger", () => {
	test(
		"node --test: the probe set before records its hit in the test file's process",
		SLOW,
		async ({ editorServer, agent }) => {
			const text = "const sum = lines.reduce((a, b) => a + b, 0);";
			const cwd = await probed(editorServer, agent, "node-tests", "orders.test.js", text);
			const run = await underDebugger(agent, `'${inject("nodeProgram")}' --test orders.test.js`, cwd);
			expect(run.code, run.output).toBe(0);
			expect(run.followed.node).toEqual([expect.stringMatching(/^orders\.test\.js \[\d+\]$/)]);
			const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
			expect(hit?.values.find((value) => value.name === "lines")?.value).toContain("[3, 4]");
			expect(hit?.frames[1]).toMatchObject({
				line: lineOf(join(cwd, "orders.test.js"), "const result = total(lines);"),
			});
		},
	);

	test(
		"Vitest: a probe in TypeScript records its hit in Vitest's worker, through the source map",
		SLOW,
		async ({ editorServer, agent }) => {
			const text = "const sum = order.lines.reduce((a, b) => a + b, 0);";
			const cwd = await probed(editorServer, agent, "node-tests", "orders.spec.ts", text);
			const vitest = join(import.meta.dirname, "..", "..", "node_modules", "vitest", "vitest.mjs");
			const run = await underDebugger(
				agent,
				`'${inject("nodeProgram")}' '${vitest}' run --globals --root . orders.spec.ts`,
				cwd,
			);
			expect(run.code, run.output).toBe(0);
			expect(run.followed.node.length).toBeGreaterThan(1);
			const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
			expect(hit?.place.line).toBe(lineOf(join(cwd, "orders.spec.ts"), text));
			expect(hit?.values.find((value) => value.name === "order")?.children?.map((child) => child.name)).toEqual(
				expect.arrayContaining(["id", "lines"]),
			);
		},
	);

	for (const [platform, fixture, host] of [
		["VSTest", "dotnet-vstest", "testhost"],
		["Microsoft.Testing.Platform", "dotnet-mtp", "Orders.Tests"],
	] as const) {
		test(
			`dotnet test on ${platform}: the test host waits for the debugger, which records the probe's hit`,
			SLOW,
			async ({ editorServer, agent }) => {
				const text = "var total = lines.Sum();";
				const cwd = await probed(editorServer, agent, fixture, "OrderTests.cs", text, ["dotnet", "build", "-v", "q"]);
				const run = await underDebugger(agent, "dotnet test", cwd);
				expect(run.code, run.output).toBe(0);
				expect(run.followed.processes).toEqual([
					expect.objectContaining({ kind: "dotnet", name: host, attached: true }),
				]);
				const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
				expect(hit).toMatchObject({
					place: { line: lineOf(join(cwd, "OrderTests.cs"), text) },
					app: expect.stringContaining("dotnet test"),
				});
				expect(hit?.values.map((value) => value.name)).toEqual(expect.arrayContaining(["lines", "total"]));
				// Microsoft.Testing.Platform's break once the debugger attached went on without stopping for anyone.
				const list = await agent.debug<DebugList>({ action: "list" });
				expect(list.stops).toEqual([]);
			},
		);
	}

	test(
		"Python's unittest: each Python process waits for the debugger, a spawned multiprocessing worker's too, which records the probe's hits in each",
		SLOW,
		async ({ editorServer, agent }) => {
			const text = "amount = sum(lines)";
			const cwd = await probed(editorServer, agent, "python-tests", "orders.py", text);
			const run = await underDebugger(agent, `'${pythonProgram()}' -m unittest -v`, cwd);
			expect(run.code, run.output).toBe(0);
			expect(run.output).toContain("OK");
			expect(run.output).not.toContain("[castro]");
			expect(run.followed.processes).toEqual([
				expect.objectContaining({ kind: "python", attached: true }),
				expect.objectContaining({ kind: "python", attached: true }),
				expect.objectContaining({ kind: "python", attached: true }),
			]);
			const found = (await agent.until(hits("p1"), 3)) as Extract<DebugEvent, { kind: "hit" }>[];
			const totals = found.map((hit) => hit.values.find((value) => value.name === "lines")?.value).sort();
			expect(totals).toEqual(["[1, 2]", "[10, 20]", "[3, 4]"]);
			expect(new Set(found.map((hit) => hit.app)).size).toBe(3);
		},
	);

	test(
		"stopping debugging in the editor tells the agent to stop its command, which js-debug leaves",
		SLOW,
		async ({ editorServer, editor, agent }) => {
			const cwd = realpathSync(editorServer.home);
			const running = underDebugger(agent, `'${inject("nodeProgram")}' -e "setTimeout(() => {}, 60000)"`, cwd);
			const deadline = Date.now() + 30_000;
			for (;;) {
				const list = await agent.debug<DebugList>({ action: "list" });
				if (list.commands[0]?.node.length) break;
				if (Date.now() > deadline) throw new Error(`js-debug followed nothing: ${JSON.stringify(list.commands)}`);
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
			await editor.request("nvim_exec_lua", ["require('castro.debug').stop()", []]);
			const [stopped] = await agent.until((event) => event.kind === "run-stopped");
			expect(stopped).toMatchObject({ why: "the user stopped debugging in the editor" });
			const run = await running;
			expect(run.code).not.toBe(0);
			const list = await agent.debug<DebugList>({ action: "list" });
			expect(list.commands).toEqual([]);
		},
	);
});

/** The line of a file holding text. */
function lineOf(file: string, text: string): number {
	return (
		readFileSync(file, "utf8")
			.split("\n")
			.findIndex((each) => each.includes(text)) + 1
	);
}

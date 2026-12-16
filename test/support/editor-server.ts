import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { neovimEnvironment, neovimInit } from "../../src/editor/neovim-environment.ts";
import { EditorConnection } from "../../src/editor/rpc.ts";
import { editorServerPaths, setAsideDir } from "../../src/editor/server.ts";
import { type Workspace, workspaceOf } from "../../src/editor/workspace.ts";
import { keysPaths } from "../../src/keymap/places.ts";
import { logFile } from "../../src/log.ts";

export interface TestEditorServerOptions {
	/** Castro's Neovim. */
	neovim: string;
	/** Castro's Node and castro.js, which the editor server runs for what it asks castro to do. */
	castro: { node: string; script: string };
	/** Where tools are installed. */
	toolsDir: string;
	/** The folder holding Castro's configuration as nvim/, such as the built package. */
	configHome: string;
	/** The plugin folder for that configuration's lockfile. */
	plugins: string;
	/** Variables of the environment castro would have been started with, beside the throwaway HOME. */
	env?: Record<string, string>;
	/** Sets up the throwaway home folder before Neovim starts. */
	prepareHome?: (home: string) => void;
	/** The folder Neovim starts in, inside the throwaway home; the home itself by default. */
	cwd?: string;
}

/**
 * A headless Castro Neovim listening on a socket, as an editor server, started with the environment Castro gives it
 * under a throwaway home folder, so it never touches yours.
 */
export class TestEditorServer {
	readonly socketPath: string;
	/** The throwaway home folder. */
	readonly home: string;
	/** The workspace it serves: that of the folder it started in. */
	readonly workspace: Workspace;
	/** The folder where processes meet its debugger, as Castro's Python hook does, in place of the user's. */
	readonly debugDir: string;
	readonly exited: Promise<number | null>;
	readonly #process: ChildProcess;
	readonly #root: string;
	readonly #temporary: string;

	private constructor(root: string, socketPath: string, child: ChildProcess, temporary: string, workspace: Workspace) {
		this.#root = root;
		this.#temporary = temporary;
		this.debugDir = join(temporary, "debug");
		this.workspace = workspace;
		this.home = join(root, "home");
		this.socketPath = socketPath;
		this.#process = child;
		this.exited = new Promise((resolve) => child.once("exit", resolve));
	}

	static async start(options: TestEditorServerOptions): Promise<TestEditorServer> {
		// Short, because macOS limits socket paths to 104 bytes, so the sockets castro derives for the home folder stay in
		// it, rather than in the folder under /tmp that every editor server of the user shares.
		const root = realpathSync(mkdtempSync("/tmp/castro-n-"));
		const home = join(root, "home");
		mkdirSync(home);
		options.prepareHome?.(home);
		const socketPath = join(root, "nvim.sock");
		// A temporary folder of its own, short enough for macOS's socket paths, and a Roslyn daemon of its own, which exits
		// with it and which stop() waits for. Roslyn finds its daemon through a socket in /tmp, whatever TMPDIR says, named
		// from its install path unless ROSLYN_LANGUAGE_SERVER_DAEMON_PIPE_NAME names it; the daemon removes it as it exits.
		const temporary = realpathSync(mkdtempSync("/tmp/castro-t-"));
		const workspace = workspaceOf(join(home, options.cwd ?? ""), home);
		const env = neovimEnvironment(
			{
				PATH: process.env.PATH,
				HOME: home,
				TMPDIR: `${temporary}/`,
				ROSLYN_LANGUAGE_SERVER_DAEMON_KEEPALIVE: "0",
				ROSLYN_LANGUAGE_SERVER_DAEMON_PIPE_NAME: `${basename(temporary)}-roslyn`,
				CASTRO_DEBUG_DIR: join(temporary, "debug"),
				// CodeLLDB's own log, on its standard error, which nvim-dap keeps and a failed test shows.
				RUST_LOG: "error,codelldb=debug",
				...toolchainHomes(),
				...options.env,
			},
			{ configHome: options.configHome, plugins: options.plugins, editorHome: join(home, ".castro", "nvim") },
			"editor-server",
			{
				castro: options.castro,
				toolsDir: options.toolsDir,
				languageServers: join(home, ".castro", "language-servers.json"),
				workspace,
				logFile: logFile(home),
				setAsideDir: setAsideDir(workspace.root, home),
				keysFile: keysPaths(home).editor,
			},
		);
		const child = spawn(options.neovim, ["--headless", "--listen", socketPath, "-u", neovimInit(options.configHome)], {
			env,
			cwd: join(home, options.cwd ?? ""),
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		child.stderr?.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		const server = new TestEditorServer(root, socketPath, child, temporary, workspace);
		// Neovim's socket file appears when it binds, a moment before it listens, so it is ready once a connection is taken.
		const deadline = Date.now() + 10_000;
		while (!(await acceptsConnections(socketPath))) {
			if (Date.now() > deadline || child.exitCode !== null) {
				await server.stop();
				throw new Error(`Neovim did not start listening on its socket:\n${stderr}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return server;
	}

	connect(): Promise<EditorConnection> {
		return EditorConnection.connect(this.socketPath);
	}

	/**
	 * What the editor server knows of a buffer's language servers, for a test to fail with when one did not attach or
	 * load: the clients, the buffer's file type, the tools being installed, the .NET Roslyn runs on, the messages, and the
	 * ends of the language servers' log and Castro's.
	 */
	async languageServersState(editor: EditorConnection, buffer: number): Promise<string> {
		const state = await editor.request<string>("nvim_exec_lua", [
			`local buffer = ...
			local lines = {}
			for _, client in ipairs(vim.lsp.get_clients()) do
				table.insert(lines, ('client %s (%d) on buffers %s'):format(client.name, client.id, vim.inspect(vim.tbl_keys(client.attached_buffers))))
			end
			table.insert(lines, 'filetype: ' .. vim.bo[buffer].filetype)
			local tools = require('castro.tools')
			table.insert(lines, 'installing: ' .. table.concat(tools.installing(), ', ') .. ', ' .. tostring(tools.working()))
			table.insert(lines, 'dotnet: ' .. vim.fn.exepath('dotnet') .. ', DOTNET_ROOT ' .. tostring(vim.env.DOTNET_ROOT))
			table.insert(lines, 'messages: ' .. vim.fn.execute('messages'))
			local log = io.open(vim.lsp.log.get_filename())
			if log then table.insert(lines, 'lsp.log: ' .. log:read('*a'):sub(-6000)) log:close() end
			return table.concat(lines, '\\n')`,
			[buffer],
		]);
		return `${state}\ncastro.log: ${this.castroLog(4000)}`;
	}

	/** The end of Castro's log in the test's home folder, which the editor server and an agent's link write to. */
	castroLog(characters: number): string {
		try {
			return readFileSync(logFile(this.home), "utf8").slice(-characters);
		} catch {
			return "";
		}
	}

	/**
	 * Records it as its workspace's editor server, as castro records the editor servers it starts, so castro's code
	 * finds it where it looks for one, as an agent does.
	 */
	recordAsWorkspaceEditorServer(): void {
		const { pid } = this.#process;
		if (pid === undefined) throw new Error("Neovim did not start");
		const paths = editorServerPaths(this.workspace.root, this.home);
		if (!paths.record.startsWith(`${this.home}/`)) throw new Error(`${paths.record} is outside the test's home folder`);
		mkdirSync(join(paths.record, ".."), { recursive: true, mode: 0o700 });
		symlinkSync(this.socketPath, paths.socket);
		const record = { workspace: this.workspace.root, socket: paths.socket, pid, started: Date.now() };
		writeFileSync(paths.record, JSON.stringify({ ...record, castro: "test", neovim: "test" }));
	}

	/** Neovim's process. */
	get pid(): number {
		const { pid } = this.#process;
		if (pid === undefined) throw new Error("Neovim did not start");
		return pid;
	}

	/** Kills Neovim at once, as a crash would. */
	kill(): void {
		this.#process.kill("SIGKILL");
	}

	/** Stops Neovim, killing it if it has not exited a few seconds after being asked to. */
	async stop(): Promise<void> {
		// What it has castro do, such as installing a tool with npm, outlives it, and would write into the folders removed
		// below.
		const steps = this.#process.pid === undefined ? [] : descendantsOf(this.#process.pid);
		if (this.#process.exitCode === null && this.#process.signalCode === null) {
			if (!this.#process.killed) this.#process.kill("SIGTERM");
			const timer = setTimeout(() => this.#process.kill("SIGKILL"), 5000);
			await this.exited;
			clearTimeout(timer);
		}
		for (const pid of steps) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
		// Roslyn's daemon outlives its editor server by a moment, writing into the temporary folder as it ends, and one
		// killed for taking too long leaves its socket in /tmp, by the name the server gave it.
		await endProcessesUsing(this.#temporary);
		rmSync(join("/tmp", `${basename(this.#temporary)}-roslyn`), { force: true });
		// Language servers the editor server started can still be writing as they exit.
		rmSync(this.#root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
		rmSync(this.#temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

let homes: Record<string, string> | undefined;

/**
 * Go's caches and Rust's toolchains as yours are, which the test's home folder lacks: a Go tool the editor server
 * builds, as Delve, takes its modules from your caches rather than downloading them into the test's home, whose module
 * cache go makes read-only, and CodeLLDB, which asks rustc where Rust's sources are, finds your toolchain rather than
 * have rustup install one into the test's home.
 */
function toolchainHomes(): Record<string, string> {
	if (!homes) {
		homes = {};
		const go = spawnSync("go", ["env", "GOMODCACHE", "GOCACHE", "GOPATH"], { encoding: "utf8" });
		const [modules, build, path] = go.status === 0 ? go.stdout.trim().split("\n") : [];
		if (modules && build && path) Object.assign(homes, { GOMODCACHE: modules, GOCACHE: build, GOPATH: path });
		for (const [name, folder] of [
			["RUSTUP_HOME", process.env.RUSTUP_HOME ?? join(homedir(), ".rustup")],
			["CARGO_HOME", process.env.CARGO_HOME ?? join(homedir(), ".cargo")],
		] as const) {
			if (existsSync(folder)) homes[name] = folder;
		}
	}
	return homes;
}

/**
 * Waits for the processes that use a temporary folder to end, killing those left after a while: every .NET program,
 * such as Roslyn's daemon and the dotnet restore it runs, keeps a diagnostic socket in the temporary folder it started
 * with.
 */
async function endProcessesUsing(folder: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		const users = processesWithSocketsIn(folder);
		if (users.length === 0) return;
		if (Date.now() > deadline) {
			for (const pid of users) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {}
			}
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** The processes with a Unix socket in a folder. */
function processesWithSocketsIn(folder: string): number[] {
	const listed = spawnSync("/usr/sbin/lsof", ["-a", "-U", "-F", "pn"], { encoding: "utf8" }).stdout ?? "";
	const found = new Set<number>();
	let pid = 0;
	for (const line of listed.split("\n")) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		else if (line.startsWith(`n${folder}/`)) found.add(pid);
	}
	return [...found];
}

/** The processes a process started that still run, and those they started in turn. */
function descendantsOf(pid: number): number[] {
	const listed = spawnSync("/usr/bin/pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout ?? "";
	return listed
		.split("\n")
		.map(Number)
		.filter((child) => Number.isSafeInteger(child) && child > 0)
		.flatMap((child) => [child, ...descendantsOf(child)]);
}

/** Whether a socket takes a connection now, which it then closes. */
async function acceptsConnections(socketPath: string): Promise<boolean> {
	const connection = await EditorConnection.connect(socketPath).catch(() => undefined);
	await connection?.close();
	return connection !== undefined;
}

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { TerminalSession } from "./terminal.ts";

const execFileAsync = promisify(execFile);

/**
 * Kills every process whose command line runs from a folder, such as an editor server, and waits for them to end.
 * castro's own processes show a title of their own instead, and end with the panes herdr ends.
 */
async function endProcessesUnder(folder: string): Promise<void> {
	const { stdout } = await execFileAsync("/bin/ps", ["-axo", "pid=,command="]);
	const pids = stdout.split("\n").flatMap((line) => {
		const match = /^\s*(\d+)\s+(.*)$/.exec(line);
		const pid = Number(match?.[1]);
		return match?.[2]?.includes(`${folder}/`) && pid !== process.pid ? [pid] : [];
	});
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	for (const pid of pids) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	const deadline = Date.now() + 5000;
	while (pids.some(alive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * A throwaway herdr server: a named session under a throwaway home folder, so it shares nothing with your herdr,
 * not even the plugin registry, which reaches every session of one home.
 */
export class TestHerdr {
	readonly root: string;
	readonly home: string;
	readonly session: string;
	readonly env: Record<string, string>;
	#server: ChildProcess | undefined;
	#serverExited: Promise<void> = Promise.resolve();

	private constructor(root: string, home: string, session: string, env: Record<string, string>) {
		this.root = root;
		this.home = home;
		this.session = session;
		this.env = env;
	}

	/**
	 * Starts a server whose panes get env on top of a clean environment, with the throwaway home's ~/.local/bin first on
	 * the PATH, where a test installs castro as you would.
	 */
	static async start(env: Record<string, string> = {}): Promise<TestHerdr> {
		// In /tmp rather than the longer os.tmpdir(), since herdr's sockets live in the session's folder and macOS
		// limits socket paths to 104 bytes.
		const root = realpathSync(mkdtempSync("/tmp/castro-herdr-"));
		const home = join(root, "home");
		const configDir = join(home, ".config", "herdr");
		mkdirSync(configDir, { recursive: true });
		// No first-run setup, and no checks of herdr.dev that would make tests depend on the network.
		writeFileSync(
			join(configDir, "config.toml"),
			"onboarding = false\n\n[update]\nversion_check = false\nmanifest_check = false\n",
		);
		const session = `castro-e2e-${randomUUID().slice(0, 6)}`;
		const longestSocket = join(configDir, "sessions", session, "herdr-client.sock");
		if (Buffer.byteLength(longestSocket) > 103) throw new Error(`herdr's socket path is too long: ${longestSocket}`);
		const herdr = new TestHerdr(root, home, session, {
			PATH: `${join(home, ".local", "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
			HOME: home,
			SHELL: "/bin/zsh",
			LANG: "en_US.UTF-8",
			...env,
		});
		try {
			await herdr.startServer();
		} catch (error) {
			await herdr.stop();
			throw error;
		}
		return herdr;
	}

	/** Starts the server, which restores the session it finds, as starting herdr again would. */
	async startServer(): Promise<void> {
		const log = openSync(join(this.root, "server.log"), "a");
		const server = spawn("herdr", ["--session", this.session, "server"], {
			env: this.env,
			stdio: ["ignore", log, log],
		});
		closeSync(log);
		this.#server = server;
		this.#serverExited = new Promise((resolve) => server.once("exit", () => resolve()));
		// Only bounds a hang, so it allows for a machine busy with the rest of the suite.
		const deadline = Date.now() + 30_000;
		while (
			!(await this.cli("pane", "list").then(
				() => true,
				() => false,
			))
		) {
			if (Date.now() > deadline || server.exitCode !== null) {
				throw new Error(
					`herdr server ${this.session} did not start:\n${readFileSync(join(this.root, "server.log"), "utf8")}`,
				);
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}

	/** Runs a herdr command against this server and returns its JSON result. */
	async cli<T = unknown>(...args: string[]): Promise<T> {
		const { stdout } = await execFileAsync("herdr", ["--session", this.session, ...args], { env: this.env });
		return (stdout.trim() ? (JSON.parse(stdout) as { result: T }).result : undefined) as T;
	}

	/** Runs a herdr command against this server and returns what it printed, for the commands that print text. */
	async cliText(...args: string[]): Promise<string> {
		const { stdout } = await execFileAsync("herdr", ["--session", this.session, ...args], { env: this.env });
		return stdout;
	}

	/** Attaches a herdr client in a terminal, as you would see it, to send it keys and mouse clicks. */
	attachClient(options: { cols?: number; rows?: number } = {}): TerminalSession {
		return TerminalSession.start("herdr", ["--session", this.session], { cwd: this.home, env: this.env, ...options });
	}

	/**
	 * Stops the server and its panes, killing it if it has not exited a few seconds after being asked to, and ends what
	 * still runs from its folder before removing it: an editor server the plugin started runs detached and writes into
	 * the home folder, so removing it underneath one fails and leaves it running.
	 */
	async stop(): Promise<void> {
		await this.stopServer();
		// A plugin command herdr left running can start an editor server after the first look.
		for (let attempt = 1; ; attempt++) {
			await endProcessesUnder(this.root);
			try {
				// An agent in a pane herdr ended may still be writing its last files for a moment.
				rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
				return;
			} catch (error) {
				if (attempt === 3) throw error;
			}
		}
	}

	/** Stops the server, as a restart of herdr would, leaving its session to restore. */
	async stopServer(): Promise<void> {
		const server = this.#server;
		if (!server) return;
		await this.cli("server", "stop").catch(() => {});
		if (server.exitCode === null && server.signalCode === null) {
			const timer = setTimeout(() => server.kill("SIGKILL"), 5000);
			await this.#serverExited;
			clearTimeout(timer);
		}
		this.#server = undefined;
	}
}

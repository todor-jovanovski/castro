import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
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
 * A throwaway herdr server: a named session under a throwaway home folder, so it shares nothing with your herdr,
 * not even the plugin registry, which reaches every session of one home.
 */
export class TestHerdr {
	readonly root: string;
	readonly home: string;
	readonly session: string;
	readonly env: Record<string, string>;
	readonly #server: ChildProcess;
	readonly #serverExited: Promise<void>;

	private constructor(root: string, home: string, session: string, env: Record<string, string>) {
		this.root = root;
		this.home = home;
		this.session = session;
		this.env = env;
		const log = openSync(join(root, "server.log"), "w");
		this.#server = spawn("herdr", ["--session", session, "server"], { env, stdio: ["ignore", log, log] });
		closeSync(log);
		this.#serverExited = new Promise((resolve) => this.#server.once("exit", () => resolve()));
	}

	static async start(): Promise<TestHerdr> {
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
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: home,
			SHELL: "/bin/zsh",
			LANG: "en_US.UTF-8",
		});
		const socket = join(configDir, "sessions", session, "herdr.sock");
		const deadline = Date.now() + 10_000;
		while (!existsSync(socket)) {
			if (Date.now() > deadline) {
				const log = readFileSync(join(root, "server.log"), "utf8");
				await herdr.stop();
				throw new Error(`herdr server ${session} did not start:\n${log}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		return herdr;
	}

	/** Runs a herdr command against this server and returns its JSON result. */
	async cli<T = unknown>(...args: string[]): Promise<T> {
		const { stdout } = await execFileAsync("herdr", ["--session", this.session, ...args], { env: this.env });
		return (stdout.trim() ? (JSON.parse(stdout) as { result: T }).result : undefined) as T;
	}

	/** Attaches a herdr client in a terminal, as you would see it, to send it keys and mouse clicks. */
	attachClient(options: { cols?: number; rows?: number } = {}): TerminalSession {
		return TerminalSession.start("herdr", ["--session", this.session], { cwd: this.home, env: this.env, ...options });
	}

	/** Stops the server and its panes, killing it if it has not exited a few seconds after being asked to. */
	async stop(): Promise<void> {
		await this.cli("server", "stop").catch(() => {});
		if (this.#server.exitCode === null && this.#server.signalCode === null) {
			const timer = setTimeout(() => this.#server.kill("SIGKILL"), 5000);
			await this.#serverExited;
			clearTimeout(timer);
		}
		rmSync(this.root, { recursive: true, force: true });
	}
}

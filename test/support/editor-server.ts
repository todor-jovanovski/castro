import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorConnection } from "../../src/editor/rpc.ts";

/**
 * A headless Neovim listening on a socket, as an editor server, with its data, state and cache folders in a throwaway
 * folder so it never touches yours.
 */
export class TestEditorServer {
	readonly socketPath: string;
	readonly exited: Promise<number | null>;
	readonly #process: ChildProcess;
	readonly #root: string;

	private constructor(root: string, socketPath: string, child: ChildProcess) {
		this.#root = root;
		this.socketPath = socketPath;
		this.#process = child;
		this.exited = new Promise((resolve) => child.once("exit", resolve));
	}

	/** Starts this Neovim with the configuration at initPath, or with none when it is "NONE". */
	static async start(program: string, initPath: string): Promise<TestEditorServer> {
		// Short, because macOS limits socket paths to 104 bytes.
		const root = realpathSync(mkdtempSync(join(tmpdir(), "castro-nvim-")));
		const socketPath = join(root, "nvim.sock");
		const xdg = Object.fromEntries(
			["CONFIG", "DATA", "STATE", "CACHE"].map((name) => [`XDG_${name}_HOME`, join(root, name.toLowerCase())]),
		);
		for (const dir of Object.values(xdg)) mkdirSync(dir);
		const child = spawn(program, ["--headless", "--listen", socketPath, "-u", initPath], {
			env: { PATH: process.env.PATH, HOME: root, ...xdg },
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		child.stderr?.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		const server = new TestEditorServer(root, socketPath, child);
		const deadline = Date.now() + 10_000;
		while (!existsSync(socketPath)) {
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

	/** Kills Neovim at once, as a crash would. */
	kill(): void {
		this.#process.kill("SIGKILL");
	}

	/** Stops Neovim, killing it if it has not exited a few seconds after being asked to. */
	async stop(): Promise<void> {
		if (this.#process.exitCode === null && this.#process.signalCode === null) {
			if (!this.#process.killed) this.#process.kill("SIGTERM");
			const timer = setTimeout(() => this.#process.kill("SIGKILL"), 5000);
			await this.exited;
			clearTimeout(timer);
		}
		rmSync(this.#root, { recursive: true, force: true });
	}
}

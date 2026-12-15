// The agent's side of the debugger in the editor server, for the tests that drive it as the agent does: through its
// EditorLink, with its events gathered, and, when a wait fails, what the debugger had set and nvim-dap's log.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DebugEvent } from "../../src/agent/debug-format.ts";
import { EditorLink } from "../../src/agent/editor-link.ts";
import type { EditorServerRuntime } from "../../src/editor/server.ts";
import { logFile } from "../../src/log.ts";
import { test as base } from "./fixtures.ts";

export const SESSION = "debug-test-session";

export interface DebugAgent {
	events: DebugEvent[];
	debug<T>(params: Record<string, unknown>): Promise<T>;
	/** Waits until the events satisfy done, and returns those that do. */
	until(done: (event: DebugEvent) => boolean, count?: number, ms?: number): Promise<DebugEvent[]>;
	/** What says why the debugger did not do what a test expected: nvim-dap's log, its adapters' and Castro's. */
	diagnosis(): string;
}

/** What sets a debug session up: attaching, its breakpoints and their changes. */
const SETUP = /command = "(attach|setBreakpoints|configurationDone|startDebugging)"|event = "(initialized|breakpoint)"/;

/**
 * nvim-dap's log, of the debug adapters' messages, those Castro takes first among them, and Castro's requests: how the
 * sessions were set up, and their last messages, with the apps' output counted.
 */
function dapLogEnd(path: string): string {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		return `no log: ${(error as Error).message}`;
	}
	const entries = text.split(/\n(?=\[[A-Z]+\] )/).map((entry) => entry.replace(/\s+/g, " ").slice(0, 500));
	const output = entries.filter((entry) => entry.includes('event = "output"'));
	const rest = entries.filter((entry) => !entry.includes('event = "output"'));
	const kept = rest.filter((entry, index) => index >= rest.length - 25 || SETUP.test(entry));
	return `${output.length} output events, the last: ${output.at(-1) ?? "none"}\n${kept.join("\n").slice(-14_000)}`;
}

export const test = base.extend<{ agent: DebugAgent }>({
	agent: async ({ editorServer }, use) => {
		editorServer.recordAsWorkspaceEditorServer();
		const connection = await editorServer.connect();
		const dapLog = await connection.request<string>("nvim_exec_lua", [
			"require('dap.log').set_level('DEBUG') return require('dap.log').create_logger('dap.log'):get_path()",
			[],
		]);
		await connection.close();
		const events: DebugEvent[] = [];
		const link = new EditorLink({
			workspace: editorServer.workspace,
			home: editorServer.home,
			herdrUse: async () => undefined,
			runtime: () => ({ home: editorServer.home }) as EditorServerRuntime,
			onState: () => {},
			onSend: () => {},
			onEditAnswer: () => {},
			onDebug: (event) => events.push(event as DebugEvent),
		});
		link.setSession(SESSION);
		link.start();
		await use({
			events,
			diagnosis: () => {
				const folder = dirname(dapLog);
				const adapters = readdirSync(folder)
					.filter((name) => /^dap-.*\.log$/.test(name))
					.map((name) => `${name}:\n${readFileSync(join(folder, name), "utf8").slice(-3000)}`);
				let castroLog = "";
				try {
					castroLog = readFileSync(logFile(editorServer.home), "utf8").slice(-3000);
				} catch {}
				return [`nvim-dap's log:\n${dapLogEnd(dapLog)}`, ...adapters, `Castro's log:\n${castroLog}`].join("\n\n");
			},
			debug: (params) => link.request("debug", { ...params, owner: SESSION }),
			async until(done, count = 1, ms = 60_000) {
				const deadline = Date.now() + ms;
				for (;;) {
					const found = events.filter(done);
					if (found.length >= count) return found;
					if (Date.now() > deadline) {
						// What the debugger has set and where apps stopped, for a failure that happened once and cannot be had again.
						const list = await link
							.request("debug", { action: "list", owner: SESSION })
							.catch((error: Error) => error.message);
						throw new Error(
							`${found.length} of ${count} events after ${ms} ms: ${JSON.stringify(events).slice(0, 2000)}\nThe debugger: ${JSON.stringify(list).slice(0, 4000)}\nnvim-dap's log:\n${dapLogEnd(dapLog)}`,
						);
					}
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
			},
		});
		await link.request("debug", { action: "detach", owner: SESSION }).catch(() => undefined);
		await link.stop();
	},
});

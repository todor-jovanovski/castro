// herdr's socket API (https://herdr.dev/docs/socket-api/): one JSON request per connection, answered with one line.
// The herdr plugin's commands use it rather than herdr's CLI, since each request then costs no process, and the CLI
// has no command for some of what they need, such as focusing a pane by its id.
import { connect } from "node:net";

/** An error herdr answered a request with. */
export class HerdrApiError extends Error {
	readonly code: string;

	constructor(method: string, code: string, message: string) {
		super(`herdr ${method}: ${message}`);
		this.name = "HerdrApiError";
		this.code = code;
	}
}

export interface HerdrPane {
	pane_id: string;
	workspace_id: string;
	tab_id: string;
	cwd?: string;
	focused?: boolean;
	label?: string;
	/** The agent herdr knows runs in the pane, by the name it reports, such as castro. */
	agent?: string;
}

export interface HerdrWorkspace {
	workspace_id: string;
	label: string;
}

export interface HerdrProcessInfo {
	pane_id: string;
	shell_pid?: number;
	foreground_process_group_id?: number;
	foreground_processes?: { pid: number; name: string; argv?: string[]; cwd?: string }[];
}

/** What herdr tells a plugin's command about where it was invoked, in HERDR_PLUGIN_CONTEXT_JSON. */
export interface HerdrPluginContext {
	workspace_id?: string;
	workspace_cwd?: string;
	tab_id?: string;
	focused_pane_id?: string;
	focused_pane_cwd?: string;
	invocation_source?: string;
	clicked_url?: string;
}

const DEFAULT_TIMEOUT_MS = 5000;

/** One herdr server, by its socket, which also names its session. */
export class HerdrApi {
	readonly socket: string;
	readonly #timeoutMs: number;
	#nextId = 1;

	constructor(socket: string, timeoutMs = DEFAULT_TIMEOUT_MS) {
		this.socket = socket;
		this.#timeoutMs = timeoutMs;
	}

	/** Sends one request and resolves with its result, or rejects with herdr's error. */
	request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
		const id = `castro-${process.pid}-${this.#nextId++}`;
		return new Promise<T>((resolve, reject) => {
			const socket = connect(this.socket);
			let answer = "";
			const fail = (error: Error) => {
				socket.destroy();
				reject(error);
			};
			socket.setTimeout(this.#timeoutMs, () => fail(new Error(`herdr ${method}: no answer in ${this.#timeoutMs} ms`)));
			socket.once("error", (error) => fail(new Error(`herdr ${method}: ${error.message}`)));
			socket.once("connect", () => socket.write(`${JSON.stringify({ id, method, params })}\n`));
			socket.setEncoding("utf8").on("data", (data: string) => {
				answer += data;
				const end = answer.indexOf("\n");
				if (end === -1) return;
				socket.destroy();
				let response: { result?: T; error?: { code: string; message: string } };
				try {
					response = JSON.parse(answer.slice(0, end));
				} catch {
					return reject(new Error(`herdr ${method}: answered ${answer.slice(0, end)}`));
				}
				if (response.error) return reject(new HerdrApiError(method, response.error.code, response.error.message));
				resolve(response.result as T);
			});
			socket.once("end", () => {
				if (!answer.includes("\n")) fail(new Error(`herdr ${method}: closed without answering`));
			});
		});
	}

	async workspaces(): Promise<HerdrWorkspace[]> {
		return (await this.request<{ workspaces: HerdrWorkspace[] }>("workspace.list")).workspaces;
	}

	async panes(workspace?: string): Promise<HerdrPane[]> {
		const params = workspace ? { workspace_id: workspace } : {};
		return (await this.request<{ panes: HerdrPane[] }>("pane.list", params)).panes;
	}

	/** A pane, by its id or by an id it had before it moved to another workspace; undefined if there is none. */
	async pane(pane: string): Promise<HerdrPane | undefined> {
		try {
			return (await this.request<{ pane: HerdrPane }>("pane.get", { pane_id: pane })).pane;
		} catch (error) {
			if (error instanceof HerdrApiError && /not_found/.test(error.code)) return undefined;
			throw error;
		}
	}

	async processInfo(pane: string): Promise<HerdrProcessInfo> {
		return (await this.request<{ process_info: HerdrProcessInfo }>("pane.process_info", { pane_id: pane }))
			.process_info;
	}
}

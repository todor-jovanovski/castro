// Casterm's socket (https://github.com/todor-jovanovski/casterm): one JSON request a line, answered by its id. Castro
// asks it what an environment gives an agent: to show its state, open panes, and go to one.
import { connect } from "node:net";

/** The Casterm pane this process runs in: its daemon's socket, which names the Casterm, and the pane's id. */
export interface CastermPlace {
	socket: string;
	pane: number;
}

export interface CastermPane {
	id: number;
	title: string;
	cwd: string;
	exited?: number;
}

export type CastermLayout = number | { children: CastermLayout[] };

export interface CastermSession {
	id: number;
	name: string;
	root: string;
	tabs: { id: number; layout: CastermLayout }[];
}

export interface CastermState {
	sessions: CastermSession[];
	panes: CastermPane[];
}

/** What a new terminal pane runs. */
export interface CastermTerminal {
	command: string[];
	cwd: string;
	env?: Record<string, string>;
	/** Names it as a run, which opens among the session's other runs. */
	run?: string;
	background?: boolean;
}

export function castermPlace(env: NodeJS.ProcessEnv = process.env): CastermPlace | undefined {
	const pane = Number(env.CASTERM_PANE);
	return env.CASTERM_SOCKET && Number.isInteger(pane) && pane > 0 ? { socket: env.CASTERM_SOCKET, pane } : undefined;
}

/** What ends a request before its answer. */
export interface RequestLimits {
	signal?: AbortSignal;
	/** 0 for one that waits for you, however long that takes. */
	timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;

export class CastermApi {
	readonly socket: string;

	constructor(socket: string) {
		this.socket = socket;
	}

	/** Sends one request and resolves with its result, or rejects with Casterm's error. */
	request<T>(
		method: string,
		params: Record<string, unknown> = {},
		{ signal, timeoutMs = TIMEOUT_MS }: RequestLimits = {},
	): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const socket = connect({ path: this.socket, signal });
			let answer = "";
			const fail = (why: string) => {
				socket.destroy();
				reject(new Error(`Casterm ${method}: ${why}`));
			};
			socket.setTimeout(timeoutMs, () => fail(`no answer in ${timeoutMs} ms`));
			socket.once("error", (error) => fail(error.message));
			socket.once("connect", () => socket.write(`${JSON.stringify({ id: 1, method, params })}\n`));
			socket.setEncoding("utf8").on("data", (data: string) => {
				answer += data;
				const end = answer.indexOf("\n");
				if (end === -1) return;
				let reply: { result?: T; error?: string };
				try {
					reply = JSON.parse(answer.slice(0, end));
				} catch {
					return fail(`answered ${answer.slice(0, end)}`);
				}
				if (reply.error !== undefined) return fail(reply.error);
				socket.destroy();
				resolve(reply.result as T);
			});
			socket.once("end", () => fail("closed without answering"));
		});
	}

	state(): Promise<CastermState> {
		return this.request<CastermState>("state");
	}

	async pane(id: number): Promise<CastermPane | undefined> {
		return (await this.state()).panes.find((pane) => pane.id === id);
	}

	/** The session a pane is in now, wherever it was moved. */
	async sessionOf(pane: number): Promise<CastermSession | undefined> {
		const holds = (layout: CastermLayout): boolean =>
			typeof layout === "number" ? layout === pane : layout.children.some(holds);
		return (await this.state()).sessions.find((session) => session.tabs.some((tab) => holds(tab.layout)));
	}

	focus(pane: number): Promise<void> {
		return this.request("focus", { pane });
	}

	async newTab(session: number, terminal: CastermTerminal, name?: string): Promise<number> {
		return (await this.request<{ pane: number }>("new-tab", { session, ...(name ? { name } : {}), ...terminal })).pane;
	}

	/** Opens a file beside a pane, in the editor that is there if one is. */
	open(target: string, pane: number, line?: number): Promise<void> {
		return this.request("open", { target, pane, ...(line ? { line } : {}) });
	}
}

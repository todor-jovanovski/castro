// The commands an open session takes on its socket (ADR-0023): one JSON line per command, answered with one JSON line,
// any number per connection. Only you can reach the socket, since its folder is yours alone.
import { createConnection, createServer, type Server, type Socket } from "node:net";
import type { OpenSessionRecord } from "./open-sessions.ts";

export type SessionCommand =
	/** Stops the run the session is working on, as Esc in its pane does, dismissing a question the run asked. */
	| { command: "stop" }
	/** Sends it a message, as typing it in its pane does: started at once when idle, or steering the run it works on. */
	| { command: "message"; text: string }
	/** Answers its record as it is now. */
	| { command: "record" }
	/** Opens its model picker, as the global shortcut to switch account does, once its pane has your keys. */
	| { command: "pick-model" }
	/** Opens its review picker, as the global shortcut to review does, once its pane has your keys. */
	| { command: "review" }
	/**
	 * Tells it something another agent noticed, as that a second agent started changing files in its checkout: shown
	 * to you in its pane, and given to its agent with its next turn, or steering the run it works on.
	 */
	| { command: "notice"; text: string; from?: string };

export type SessionAnswer = { ok: true; said: string; record?: OpenSessionRecord } | { ok: false; error: string };

/** How long an agent may take to answer before the orchestrator says it is not answering. */
export const ANSWER_TIMEOUT_MS = 5000;
const MAX_LINE_BYTES = 1024 * 1024;
const IDLE_CONNECTION_MS = 30_000;

/** Sends one command to an open session and resolves with its answer; never rejects. */
export function sendSessionCommand(
	socket: string,
	command: SessionCommand,
	timeoutMs = ANSWER_TIMEOUT_MS,
): Promise<SessionAnswer> {
	return new Promise((resolve) => {
		const connection = createConnection(socket);
		let buffered = "";
		let settled = false;
		const settle = (answer: SessionAnswer) => {
			if (settled) return;
			settled = true;
			connection.destroy();
			resolve(answer);
		};
		connection.setTimeout(timeoutMs, () => settle({ ok: false, error: "It is not answering; it may be busy" }));
		connection.once("error", (error: NodeJS.ErrnoException) =>
			settle({
				ok: false,
				error: error.code === "ECONNREFUSED" || error.code === "ENOENT" ? "It is no longer open" : error.message,
			}),
		);
		connection.once("connect", () => connection.write(`${JSON.stringify(command)}\n`));
		connection.setEncoding("utf8").on("data", (data: string) => {
			buffered += data;
			const end = buffered.indexOf("\n");
			if (end === -1) return;
			try {
				settle(JSON.parse(buffered.slice(0, end)) as SessionAnswer);
			} catch {
				settle({ ok: false, error: `It answered ${buffered.slice(0, Math.min(end, 200))}` });
			}
		});
		connection.once("close", () => settle({ ok: false, error: "It closed the connection without answering" }));
	});
}

/** Answers commands on a socket with a handler; the server never keeps the process running on its own. */
export function serveSessionCommands(
	socket: string,
	handle: (command: SessionCommand) => Promise<SessionAnswer> | SessionAnswer,
): Promise<Server> {
	const server = createServer((connection) => answerConnection(connection, handle));
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(socket, () => {
			server.off("error", reject);
			server.unref();
			resolve(server);
		});
	});
}

function answerConnection(
	connection: Socket,
	handle: (command: SessionCommand) => Promise<SessionAnswer> | SessionAnswer,
): void {
	let buffered = "";
	connection.on("error", () => connection.destroy());
	// A client that says nothing for a while is gone, or never meant to ask.
	connection.setTimeout(IDLE_CONNECTION_MS, () => connection.destroy());
	connection.setEncoding("utf8").on("data", (data: string) => {
		buffered += data;
		if (buffered.length > MAX_LINE_BYTES) {
			connection.destroy();
			return;
		}
		for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
			const line = buffered.slice(0, end);
			buffered = buffered.slice(end + 1);
			void answer(line, handle).then((reply) => {
				if (!connection.destroyed) connection.write(`${JSON.stringify(reply)}\n`);
			});
		}
	});
}

/** The command a line asks for, or why it is none; anything else a client sends must never reach the agent. */
function parseCommand(line: string): SessionCommand | string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return "A command is one line of JSON";
	}
	const { command, text, from } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<
		string,
		unknown
	>;
	if (command === "stop" || command === "record" || command === "pick-model" || command === "review")
		return { command };
	if (command !== "message" && command !== "notice") return `There is no command ${String(command)}`;
	if (typeof text !== "string" || !text.trim()) return `A ${command} needs some text`;
	if (command === "notice") return { command, text, ...(typeof from === "string" ? { from } : {}) };
	return { command, text };
}

/** Answers one line; never rejects, so no client can make the agent's process fail. */
async function answer(
	line: string,
	handle: (command: SessionCommand) => Promise<SessionAnswer> | SessionAnswer,
): Promise<SessionAnswer> {
	const command = parseCommand(line);
	if (typeof command === "string") return { ok: false, error: command };
	try {
		return await handle(command);
	} catch (error) {
		return { ok: false, error: (error as Error).message };
	}
}

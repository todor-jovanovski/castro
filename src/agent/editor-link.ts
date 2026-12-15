// Each agent's one connection to its workspace's editor server (ADR-0020): the editor server of the workspace its
// session's folder is in, as castro editor run in that folder would use. The agent connects whenever that editor
// server runs, watching for one to start and never starting one for that alone, and registers there, with its herdr
// pane and its session. Over the connection the editor server pushes your location, delivers what you send from the
// editor, your answers to proposed edits given there and what the debugger recorded for the agent's session, and the
// agent's editor tools make their requests, starting the editor server when there is none.
import { unwatchFile, watchFile } from "node:fs";
import { EditorConnection, EditorRequestAbandonedError } from "../editor/rpc.ts";
import {
	type EditorServerRecord,
	type EditorServerRuntime,
	editorServerPaths,
	ensureEditorServer,
	type HerdrUse,
	isRecordedServerLive,
	readRecord,
} from "../editor/server.ts";
import type { Workspace } from "../editor/workspace.ts";
import { log } from "../log.ts";
import type { EditorState } from "./location-line.ts";

/** What you sent from the editor (nvim/lua/castro/send.lua). */
export interface SentFromEditor {
	/** Absolute. */
	path: string;
	from: number;
	to: number;
	/** The cursor's column, when no selection was sent. */
	column?: number;
	filetype: string;
	/** The selected text. */
	text?: string;
	diagnostics: SentDiagnostic[];
	/** Where a debugged app is stopped, when one is. */
	frame?: { path?: string; line?: number; name?: string; app: string };
}

export interface SentDiagnostic {
	line: number;
	column: number;
	severity: string;
	code?: string;
	source?: string;
	message: string;
	/** The text of its line. */
	text: string;
}

/** Your answer to one of the agent's proposed edits, given in the editor (nvim/lua/castro/proposed_edit.lua). */
export type EditAnswerFromEditor = { file: string } & ({ accept: true } | { reject: string });

/** The C# solutions the editor server asks the agent to choose from. */
export interface SolutionQuestion {
	prompt: string;
	solutions: { path: string; label: string }[];
}

export interface RequestOptions {
	signal?: AbortSignal;
	onProgress?: (progress: string) => void;
	/** Asks you which C# solution to load, resolving with its path, or undefined if you dismiss it or signal aborts. */
	onSolution?: (question: SolutionQuestion, signal: AbortSignal) => Promise<string | undefined>;
}

/** What you reverted in one review, by file: how many changes, or the whole file. */
export interface RevertedInReview {
	/** What was reviewed, such as the turn "Add the form". */
	label: string;
	files: Record<string, number | "file">;
}

/** An answer the editor server gave instead of a result, such as a file type without a language server. */
export class EditorToolError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EditorToolError";
	}
}

type RequestMessage =
	| { progress: string }
	| { solution: SolutionQuestion }
	| { result: unknown }
	| { error: string }
	| { closed: true };

export interface EditorLinkOptions {
	workspace: Workspace;
	home: string;
	/** The herdr pane the agent runs in, which it registers with. */
	herdr?: { session: string; pane: string };
	/** The herdr workspace the agent's requests use the editor server for, which the agent's pane is in now. */
	herdrUse: () => Promise<HerdrUse | undefined>;
	/** What starts an editor server, from the installed version the agent runs. */
	runtime: () => EditorServerRuntime;
	/** Where you are, as the editor server pushes it, or undefined while no editor server is connected. */
	onState: (state: EditorState | undefined) => void;
	onSend: (sent: SentFromEditor) => void;
	/** Your answer to a proposed edit open in the editor, given there. */
	onEditAnswer: (answer: EditAnswerFromEditor) => void;
	/** What the debugger recorded for the agent's session, such as a probe's hit (nvim/lua/castro/debug.lua). */
	onDebug?: (event: unknown) => void;
}

/** How long an editor server may take to answer before the agent says it may be busy, as a claim allows. */
export const NOT_ANSWERING_MS = 30_000;
/** How often the agent checks whether its workspace's editor server has started, or another replaced it. */
const WATCH_INTERVAL_MS = 1000;
/** How soon the agent tries again to connect to an editor server that runs but did not take it, as when it was busy. */
const RETRY_MS = 5000;

const REGISTER =
	"local ok, agents = pcall(require, 'castro.agents') if not ok then return false end return agents.register(...)";

/** Races a promise against an abort signal, so a caller stops waiting on work it can not take back. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined, what: string): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(new EditorRequestAbandonedError(what, signal.reason));
	return new Promise<T>((resolve, reject) => {
		const abort = () => reject(new EditorRequestAbandonedError(what, signal.reason));
		signal.addEventListener("abort", abort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", abort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", abort);
				reject(error);
			},
		);
	});
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	const signal = AbortSignal.timeout(ms);
	return new Promise<T>((resolve, reject) => {
		const expire = () => reject(new Error(message));
		signal.addEventListener("abort", expire, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", expire);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", expire);
				reject(error);
			},
		);
	});
}

export class EditorLink {
	readonly workspace: Workspace;
	readonly #options: EditorLinkOptions;
	readonly #recordPath: string;
	#connection: EditorConnection | undefined;
	#record: EditorServerRecord | undefined;
	#connecting: Promise<EditorConnection | undefined> | undefined;
	/** An editor server whose version has no agents to register with, which the agent leaves alone. */
	#tooOld: EditorServerRecord | undefined;
	/** The requests waiting for their answer, with the connection each was made on. */
	readonly #requests = new Map<number, { connection: EditorConnection; answer: (message: RequestMessage) => void }>();
	#nextRequest = 1;
	#watching = false;
	#stopped = false;
	#retry: NodeJS.Timeout | undefined;
	/** The sessions the agent has worked in, whose probes' hits the editor server sends it. */
	readonly #sessions = new Set<string>();

	constructor(options: EditorLinkOptions) {
		this.#options = options;
		this.workspace = options.workspace;
		this.#recordPath = editorServerPaths(options.workspace.root, options.home).record;
	}

	/** Connects to the workspace's editor server whenever one runs, from now until stop. */
	start(): void {
		this.#stopped = false;
		if (!this.#watching) {
			this.#watching = true;
			watchFile(this.#recordPath, { interval: WATCH_INTERVAL_MS, persistent: false }, () => void this.#follow());
		}
		void this.#follow();
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		this.#watching = false;
		clearTimeout(this.#retry);
		unwatchFile(this.#recordPath);
		const connection = this.#connection;
		this.#connection = undefined;
		await connection?.close();
	}

	/** Whether the agent is connected to its workspace's editor server. */
	get connected(): boolean {
		return this.#connection !== undefined;
	}

	/** Resolves once the connection the agent has now closes, as when its editor server stops; at once without one. */
	whenDisconnected(): Promise<void> {
		return this.#connection?.closed ?? Promise.resolve();
	}

	/**
	 * Tells the editor server of a session the agent works in, whose probes' hits it gets beside those of the sessions it
	 * worked in before, as a continued session gets those of the one before it.
	 */
	setSession(session: string): void {
		if (this.#sessions.has(session)) return;
		this.#sessions.add(session);
		const connection = this.#connection;
		connection?.notify("nvim_exec_lua", [
			"local ok, agents = pcall(require, 'castro.agents') if ok and agents.set_session then agents.set_session(...) end",
			[connection.channel, session],
		]);
	}

	/** Tells the editor server you sent this agent a message, which makes it the one to send to outside herdr. */
	messaged(): void {
		const connection = this.#connection;
		connection?.notify("nvim_exec_lua", ["require('castro.agents').messaged(...)", [connection.channel]]);
	}

	/**
	 * One of the agent's editor tools' requests (nvim/lua/castro/request.lua), answered by the editor server, which
	 * starts if none runs. Progress comes while a tool is installed or a language server loads, with no time limit; an
	 * editor server that does not take the request within NOT_ANSWERING_MS fails it, and aborting abandons it, which
	 * cancels it in the language server.
	 */
	async request<T>(kind: string, params: Record<string, unknown>, options: RequestOptions = {}): Promise<T> {
		const { signal } = options;
		const connection = await abortable(this.#forRequests(), signal, kind);
		const id = this.#nextRequest++;
		const root = this.workspace.root;
		return new Promise<T>((resolve, reject) => {
			const questions = new AbortController();
			const done = () => {
				this.#requests.delete(id);
				signal?.removeEventListener("abort", abandon);
				questions.abort();
			};
			const cancel = () =>
				connection.notify("nvim_exec_lua", ["require('castro.request').cancel(...)", [connection.channel, id]]);
			const abandon = () => {
				done();
				cancel();
				reject(new EditorRequestAbandonedError(kind, signal?.reason));
			};
			this.#requests.set(id, {
				connection,
				answer: (message) => {
					if ("progress" in message) return options.onProgress?.(message.progress);
					if ("solution" in message) {
						const ask = options.onSolution?.(message.solution, questions.signal) ?? Promise.resolve(undefined);
						void ask
							.catch(() => undefined)
							.then((solution) => {
								if (!this.#requests.has(id)) return;
								connection.notify("nvim_exec_lua", [
									"require('castro.request').solution_chosen(...)",
									[connection.channel, id, solution ?? null],
								]);
							});
						return;
					}
					done();
					if ("closed" in message)
						reject(new EditorToolError(`The editor server for ${root} stopped before it answered`));
					else if ("error" in message) reject(new EditorToolError(message.error));
					else resolve(message.result as T);
				},
			});
			signal?.addEventListener("abort", abandon, { once: true });
			const taken = AbortSignal.timeout(NOT_ANSWERING_MS);
			connection
				.request("nvim_exec_lua", ["require('castro.request').start(...)", [connection.channel, id, kind, params]], {
					signal: signal ? AbortSignal.any([taken, signal]) : taken,
				})
				.catch((error: unknown) => {
					if (!this.#requests.has(id)) return;
					done();
					cancel();
					reject(
						taken.aborted
							? new EditorToolError(`The editor server for ${root} is not answering; it may be busy`)
							: error,
					);
				});
		});
	}

	/**
	 * One of the agent's file requests (nvim/lua/castro/files.lua), answered at once by the workspace's editor server if
	 * one runs, which it never starts: undefined when none runs, or it runs a version of Castro without agents. It fails
	 * once the deadline passes, which the editor server checks too, so a request it takes late is dropped there, and
	 * when signal aborts.
	 */
	fileRequest<T>(
		name: "read" | "write",
		args: unknown[],
		deadline: number,
		signal?: AbortSignal,
	): Promise<T | undefined> {
		return this.#ask<T>(`return require('castro.files').${name}(...)`, [...args, deadline], deadline, signal);
	}

	/**
	 * What you reverted in reviews for a session since it last asked (nvim/lua/castro/review.lua), from the workspace's
	 * editor server if one runs: none when none runs, or one without review, or one that does not answer by the deadline.
	 */
	async takeReverts(session: string, deadline: number): Promise<RevertedInReview[]> {
		try {
			const taken = await this.#ask<RevertedInReview[] | false>(
				"local ok, review = pcall(require, 'castro.review') if not ok then return false end return review.take(...)",
				[session],
				deadline,
			);
			return Array.isArray(taken) ? taken : [];
		} catch (error) {
			log(
				"agent",
				`could not ask the editor server what you reverted: ${(error as Error).message}`,
				this.#options.home,
			);
			return [];
		}
	}

	/**
	 * Asks the workspace's editor server, if one runs, to write a proposed edit you may have changed there to its file
	 * once more, or to close it once you answered it (nvim/lua/castro/proposed_edit.lua). Says why not, if it could not;
	 * one that does not run, or runs a version without proposed edits, has nothing of it to write.
	 */
	async proposedEdit(action: "take" | "close", file: string, deadline: number): Promise<string | undefined> {
		try {
			const answer = await this.#ask<true | false | { error: string }>(
				`local ok, edits = pcall(require, 'castro.proposed_edit') if not ok then return false end return edits.${action}(...)`,
				[file],
				deadline,
			);
			return typeof answer === "object" && answer ? answer.error : undefined;
		} catch (error) {
			return (error as Error).message;
		}
	}

	/** Runs Lua in the workspace's editor server if one runs, which it never starts, answering by the deadline. */
	async #ask<T>(lua: string, args: unknown[], deadline: number, signal?: AbortSignal): Promise<T | undefined> {
		const connection = this.#connection ?? (await abortable(this.#running(deadline), signal, "request"));
		if (!connection) return undefined;
		const left = deadline - Date.now();
		if (left <= 0) throw new EditorToolError(`The editor server for ${this.workspace.root} did not answer in time`);
		const timeout = AbortSignal.timeout(left);
		return connection.request<T>("nvim_exec_lua", [lua, args], {
			signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
		});
	}

	/** A connection to the workspace's editor server if one runs, made by the deadline. */
	async #running(deadline: number): Promise<EditorConnection | undefined> {
		const record = readRecord(this.#recordPath);
		if (!record || record.workspace !== this.workspace.root || !isRecordedServerLive(record)) return undefined;
		const busy = `The editor server for ${this.workspace.root} did not take the connection in time`;
		return withTimeout(this.#connectTo(record), Math.max(deadline - Date.now(), 0), busy);
	}

	/** The connection to the editor server the agent's requests use, starting one and claiming it for them. */
	async #forRequests(): Promise<EditorConnection> {
		const record = await ensureEditorServer(this.workspace, this.#options.runtime(), await this.#options.herdrUse());
		const connection = await this.#connectTo(record);
		if (!connection) {
			throw new EditorToolError(
				`The editor server for ${this.workspace.root} runs an older version of Castro, without the agent's editor tools; :CastroStop in the editor, and the next one runs the current version`,
			);
		}
		return connection;
	}

	/**
	 * Connects to the workspace's editor server if one runs and the agent is not connected to it, and tries again a
	 * little later while it runs without taking the agent, as when it was too busy to answer.
	 */
	async #follow(): Promise<void> {
		if (this.#stopped || !this.#watching) return;
		const record = readRecord(this.#recordPath);
		if (!record || record.workspace !== this.workspace.root || !isRecordedServerLive(record)) return;
		try {
			await this.#connectTo(record);
		} catch (error) {
			log(
				"editor",
				`could not connect to the editor server for ${this.workspace.root}, trying again: ${(error as Error).message}`,
				this.#options.home,
			);
			clearTimeout(this.#retry);
			this.#retry = setTimeout(() => void this.#follow(), RETRY_MS);
			this.#retry.unref();
		}
	}

	async #connectTo(record: EditorServerRecord): Promise<EditorConnection | undefined> {
		const same = (other: EditorServerRecord | undefined) =>
			other?.pid === record.pid && other.started === record.started;
		if (this.#connection && same(this.#record)) return this.#connection;
		if (same(this.#tooOld)) return undefined;
		while (this.#connecting) {
			const pending = await this.#connecting.catch(() => undefined);
			if (pending && same(this.#record)) return pending;
		}
		const connecting = this.#open(record);
		this.#connecting = connecting;
		try {
			return await connecting;
		} finally {
			this.#connecting = undefined;
		}
	}

	async #open(record: EditorServerRecord): Promise<EditorConnection | undefined> {
		const busy = `The editor server for ${this.workspace.root} is not answering; it may be busy`;
		const connection = await withTimeout(EditorConnection.connect(record.socket), NOT_ANSWERING_MS, busy);
		connection.onNotification("castro_location", ([state]) => {
			if (this.#connection === connection) this.#options.onState(state as EditorState);
		});
		connection.onNotification("castro_send", ([sent]) => this.#options.onSend(sent as SentFromEditor));
		connection.onNotification("castro_proposed_edit", ([answer]) =>
			this.#options.onEditAnswer(answer as EditAnswerFromEditor),
		);
		connection.onNotification("castro_request", ([id, message]) =>
			this.#requests.get(id as number)?.answer(message as RequestMessage),
		);
		connection.onNotification("castro_debug", ([event]) => this.#options.onDebug?.(event));
		let registered: false | { location: EditorState; sends: SentFromEditor[] };
		try {
			registered = await withTimeout(
				connection.request<typeof registered>("nvim_exec_lua", [
					REGISTER,
					[connection.channel, { pid: process.pid, sessions: [...this.#sessions], herdr: this.#options.herdr ?? null }],
				]),
				NOT_ANSWERING_MS,
				busy,
			);
		} catch (error) {
			await connection.close();
			throw error;
		}
		if (registered === false) {
			this.#tooOld = record;
			await connection.close();
			log(
				"editor",
				`the editor server for ${this.workspace.root} runs a version of Castro without agents to register`,
				this.#options.home,
			);
			return undefined;
		}
		if (this.#stopped) {
			await connection.close();
			return undefined;
		}
		const previous = this.#connection;
		this.#connection = connection;
		this.#record = record;
		await previous?.close();
		void connection.closed.then(() => this.#closed(connection));
		log("agent", `connected to the editor server for ${this.workspace.root}, pid ${record.pid}`, this.#options.home);
		this.#options.onState(registered.location);
		for (const sent of registered.sends) this.#options.onSend(sent);
		return connection;
	}

	#closed(connection: EditorConnection): void {
		for (const request of [...this.#requests.values()]) {
			if (request.connection === connection) request.answer({ closed: true });
		}
		if (this.#connection !== connection) return;
		this.#connection = undefined;
		this.#record = undefined;
		log("agent", `the editor server for ${this.workspace.root} closed the connection`, this.#options.home);
		this.#options.onState(undefined);
		// The next editor server may have started already, and its record with it.
		void this.#follow();
	}
}

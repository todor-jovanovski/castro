import { connect, type Socket } from "node:net";
import { decode, decodeMultiStream, ExtensionCodec, encode } from "@msgpack/msgpack";

// Castro cannot use the `neovim` npm client inside pi's process, which it shares: that client replaces the global
// console when it connects. This one speaks Neovim's msgpack-RPC with nothing else.
// Strings are decoded as UTF-8. Neovim converts a file to UTF-8 when it reads it, but a line it could not convert,
// as in a binary file, comes back with its other bytes replaced, so it must not be written back as it came.

const REQUEST = 0;
const RESPONSE = 1;
const NOTIFICATION = 2;

type Message =
	| [typeof REQUEST, number, string, unknown[]]
	| [typeof RESPONSE, number, unknown, unknown]
	| [typeof NOTIFICATION, string, unknown[]];

export type HandleKind = "Buffer" | "Window" | "Tabpage";

/** A Neovim buffer, window or tabpage, as the API takes and returns it. */
export class EditorHandle {
	readonly kind: HandleKind;
	readonly id: number;

	constructor(kind: HandleKind, id: number) {
		this.kind = kind;
		this.id = id;
	}
}

/** An error Neovim returned for a request. */
export class EditorRequestError extends Error {
	readonly method: string;
	readonly detail: unknown;

	constructor(method: string, detail: unknown) {
		const message = Array.isArray(detail) && typeof detail[1] === "string" ? detail[1] : JSON.stringify(detail);
		super(`${method}: ${message}`);
		this.name = "EditorRequestError";
		this.method = method;
		this.detail = detail;
	}
}

/** The connection closed before Neovim answered. */
export class EditorConnectionClosedError extends Error {
	readonly method: string;

	constructor(method: string, cause?: unknown) {
		super(`${method}: the connection to the editor server closed before it answered`, { cause });
		this.name = "EditorConnectionClosedError";
		this.method = method;
	}
}

/** The caller abandoned a request before Neovim answered it, as a tool does when its call is cancelled. */
export class EditorRequestAbandonedError extends Error {
	readonly method: string;

	constructor(method: string, cause?: unknown) {
		super(`${method}: abandoned before the editor server answered`, { cause });
		this.name = "EditorRequestAbandonedError";
		this.method = method;
	}
}

export interface RequestOptions {
	/**
	 * Abandons the request when aborted: it rejects at once, and Neovim's answer, if it comes, is dropped. Neovim still
	 * runs it, since msgpack-RPC cannot take a request back, so what it starts must be stopped another way.
	 */
	signal?: AbortSignal;
}

interface PendingRequest {
	method: string;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

interface ApiInfo {
	types: Record<HandleKind, { id: number }>;
}

/** One msgpack-RPC connection to Neovim over its socket. */
export class EditorConnection {
	/** Resolves when the connection has closed, from either end. */
	readonly closed: Promise<void>;
	readonly #socket: Socket;
	readonly #codec = new ExtensionCodec();
	readonly #pending = new Map<number, PendingRequest>();
	readonly #notificationHandlers = new Map<string, Set<(args: unknown[]) => void>>();
	#nextRequestId = 1;
	#isClosed = false;
	#channel = 0;

	private constructor(socket: Socket) {
		this.#socket = socket;
		// A socket error ends the read loop, which rejects whatever is pending; it must not also crash the process.
		socket.on("error", () => {});
		this.closed = this.#read();
	}

	static async connect(socketPath: string): Promise<EditorConnection> {
		const socket = connect(socketPath);
		await new Promise<void>((resolve, reject) => {
			socket.once("error", reject).once("connect", () => {
				socket.off("error", reject);
				resolve();
			});
		});
		const connection = new EditorConnection(socket);
		const [channel, apiInfo] = await connection.request<[number, ApiInfo]>("nvim_get_api_info");
		connection.#channel = channel;
		connection.#registerHandleTypes(apiInfo);
		return connection;
	}

	/** This connection's channel id in Neovim, which Lua code uses to notify it. */
	get channel(): number {
		return this.#channel;
	}

	request<T = unknown>(method: string, args: unknown[] = [], options: RequestOptions = {}): Promise<T> {
		const { signal } = options;
		if (signal?.aborted) return Promise.reject(new EditorRequestAbandonedError(method, signal.reason));
		if (this.#isClosed) return Promise.reject(new EditorConnectionClosedError(method));
		const id = this.#nextRequestId++;
		// Encoded first, so arguments msgpack cannot carry fail the call without leaving it pending.
		let encoded: Uint8Array;
		try {
			encoded = this.#encode([REQUEST, id, method, args]);
		} catch (error) {
			return Promise.reject(error);
		}
		return new Promise<T>((resolve, reject) => {
			const abandon = () => {
				if (!this.#pending.delete(id)) return;
				reject(new EditorRequestAbandonedError(method, signal?.reason));
			};
			const settled = () => signal?.removeEventListener("abort", abandon);
			this.#pending.set(id, {
				method,
				resolve: (value) => {
					settled();
					resolve(value as T);
				},
				reject: (error) => {
					settled();
					reject(error);
				},
			});
			signal?.addEventListener("abort", abandon, { once: true });
			this.#socket.write(encoded);
		});
	}

	notify(method: string, args: unknown[] = []): void {
		if (!this.#isClosed) this.#socket.write(this.#encode([NOTIFICATION, method, args]));
	}

	/**
	 * Calls handler for each notification Neovim sends with this method name; returns a function that stops it.
	 * An error thrown by the handler is the process's to handle, like any uncaught error; the connection carries on.
	 */
	onNotification(method: string, handler: (args: unknown[]) => void): () => void {
		const handlers = this.#notificationHandlers.get(method) ?? new Set();
		this.#notificationHandlers.set(method, handlers);
		handlers.add(handler);
		return () => handlers.delete(handler);
	}

	/**
	 * Closes this connection only, failing what is still pending; the editor server keeps running.
	 * It sends what was already written, but does not wait for Neovim, which may be busy, to close its end.
	 */
	close(): Promise<void> {
		this.#markClosed();
		this.#socket.end(() => this.#socket.destroy());
		return this.closed;
	}

	#encode(message: Message): Uint8Array {
		return encode(message, { extensionCodec: this.#codec });
	}

	async #read(): Promise<void> {
		let readError: unknown;
		try {
			for await (const message of decodeMultiStream(this.#socket, { extensionCodec: this.#codec })) {
				this.#dispatch(message as Message);
			}
		} catch (error) {
			// A reset connection, or bytes that are not msgpack-RPC, end it like a close.
			readError = error;
		} finally {
			this.#markClosed(readError);
			this.#socket.destroy();
		}
	}

	#markClosed(cause?: unknown): void {
		this.#isClosed = true;
		for (const pending of this.#pending.values()) {
			pending.reject(new EditorConnectionClosedError(pending.method, cause));
		}
		this.#pending.clear();
	}

	#dispatch(message: Message): void {
		switch (message[0]) {
			case RESPONSE: {
				const [, id, error, result] = message;
				const pending = this.#pending.get(id);
				this.#pending.delete(id);
				if (!pending) return;
				if (error === null || error === undefined) pending.resolve(result);
				else pending.reject(new EditorRequestError(pending.method, error));
				return;
			}
			case NOTIFICATION: {
				const [, method, args] = message;
				for (const handler of this.#notificationHandlers.get(method) ?? []) {
					try {
						handler(args);
					} catch (error) {
						setImmediate(() => {
							throw error;
						});
					}
				}
				return;
			}
			case REQUEST: {
				// Neovim waits for an answer to rpcrequest(), so even an unexpected one gets one.
				const [, id, method] = message;
				this.#socket.write(
					this.#encode([RESPONSE, id, `Castro does not answer requests from Neovim (${method})`, null]),
				);
				return;
			}
		}
	}

	/** Neovim sends buffers, windows and tabpages as msgpack extension types, whose numbers its API info gives. */
	#registerHandleTypes(apiInfo: ApiInfo): void {
		for (const kind of ["Buffer", "Window", "Tabpage"] as const) {
			this.#codec.register({
				type: apiInfo.types[kind].id,
				encode: (value) => (value instanceof EditorHandle && value.kind === kind ? encode(value.id) : null),
				decode: (data) => new EditorHandle(kind, decode(data) as number),
			});
		}
	}
}

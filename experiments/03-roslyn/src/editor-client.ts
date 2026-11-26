import { connect, type Socket } from "node:net";
import { decodeMultiStream, encode } from "@msgpack/msgpack";

export interface Position {
	path: string;
	line: number;
	column: number;
}

export type Location = Position;

/** Locations in files, and how many others (decompiled metadata, generated sources) were left out. */
export type LocationsResponse = LspResponse<Location[]> & { skipped: number };

export interface LspResponse<T> {
	ms: number;
	error: string | null;
	result: T | null;
}

interface LspRange {
	start: { line: number; character: number };
}

interface LspLocation {
	uri?: string;
	range?: LspRange;
	targetUri?: string;
	targetSelectionRange?: LspRange;
}

export interface LspDocumentSymbol {
	kind: number;
	selectionRange: LspRange;
	children?: LspDocumentSymbol[];
}

type Message = [0, number, string, unknown[]] | [1, number, unknown, unknown] | [2, string, unknown[]];

/**
 * One msgpack-RPC connection to an editor server.
 * Castro cannot use the `neovim` npm client inside pi: it replaces the global console when it connects.
 * LSP requests run in the editor server and answer with a notification, so they never block it or the caller.
 */
export class EditorClient {
	readonly #socket: Socket;
	readonly #calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
	readonly #lspResults = new Map<number, (response: LspResponse<unknown>) => void>();
	#nextId = 1;
	#channel: number | undefined;

	private constructor(socket: Socket) {
		this.#socket = socket;
		void this.#read();
	}

	static async connect(path: string): Promise<EditorClient> {
		const socket = connect(path);
		await new Promise<void>((resolve, reject) => socket.once("connect", resolve).once("error", reject));
		const client = new EditorClient(socket);
		client.#channel = ((await client.call("nvim_get_api_info", [])) as [number, unknown])[0];
		return client;
	}

	async #read(): Promise<void> {
		for await (const message of decodeMultiStream(this.#socket) as AsyncIterable<Message>) {
			if (message[0] === 1) {
				const [, id, error, result] = message;
				const call = this.#calls.get(id);
				this.#calls.delete(id);
				if (error) call?.reject(new Error(JSON.stringify(error)));
				else call?.resolve(result);
			} else if (message[0] === 2 && message[1] === "castro_lsp_result") {
				const [id, response] = message[2] as [number, LspResponse<unknown>];
				this.#lspResults.get(id)?.(response);
				this.#lspResults.delete(id);
			}
		}
	}

	call(method: string, args: unknown[]): Promise<unknown> {
		const id = this.#nextId++;
		return new Promise((resolve, reject) => {
			this.#calls.set(id, { resolve, reject });
			this.#socket.write(encode([0, id, method, args]));
		});
	}

	lua(code: string, args: unknown[] = []): Promise<unknown> {
		return this.call("nvim_exec_lua", [code, args]);
	}

	async request<T>(method: string, at: Position): Promise<LspResponse<T>> {
		const id = this.#nextId++;
		const response = new Promise<LspResponse<T>>((resolve) => this.#lspResults.set(id, resolve as (r: LspResponse<unknown>) => void));
		await this.lua("castro.request(...)", [this.#channel, id, method, at.path, at.line, at.column]);
		return response;
	}

	async definition(at: Position): Promise<LocationsResponse> {
		return toLocations(await this.request<LspLocation | LspLocation[]>("textDocument/definition", at));
	}

	async usages(at: Position): Promise<LocationsResponse> {
		return toLocations(await this.request<LspLocation[]>("textDocument/references", at));
	}

	documentSymbols(path: string): Promise<LspResponse<LspDocumentSymbol[]>> {
		return this.request("textDocument/documentSymbol", { path, line: 1, column: 1 });
	}

	/** Closes this connection only; the editor server keeps running. */
	close(): void {
		this.#socket.end();
	}
}

function toLocations(response: LspResponse<LspLocation | LspLocation[]>): LocationsResponse {
	const raw = response.result === null ? [] : Array.isArray(response.result) ? response.result : [response.result];
	const locations = raw.flatMap((location) => {
		const uri = location.targetUri ?? location.uri;
		const range = location.targetSelectionRange ?? location.range;
		if (!uri?.startsWith("file://") || !range) return [];
		return [{ path: decodeURIComponent(new URL(uri).pathname), line: range.start.line + 1, column: range.start.character + 1 }];
	});
	return { ...response, result: locations, skipped: raw.length - locations.length };
}

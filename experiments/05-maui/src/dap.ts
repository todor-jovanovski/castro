// A small Debug Adapter Protocol client over a child process's stdio.
import { type ChildProcess, spawn } from "node:child_process";

type Message = {
	seq: number;
	type: string;
	command?: string;
	event?: string;
	request_seq?: number;
	success?: boolean;
	message?: string;
	body?: Record<string, unknown>;
};

export class Dap {
	private readonly child: ChildProcess;
	private seq = 1;
	private buffer = Buffer.alloc(0);
	private readonly pending = new Map<number, { resolve: (body: never) => void; reject: (error: Error) => void }>();
	private readonly waiters: { match: (m: Message) => boolean; resolve: (m: Message) => void }[] = [];
	readonly events: Message[] = [];
	onEvent: (m: Message) => void = () => {};

	constructor(command: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
		this.child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env });
		this.child.stdout?.on("data", (chunk: Buffer) => this.receive(chunk));
		this.child.stderr?.on("data", () => {});
	}

	request<T = Record<string, unknown>>(command: string, args?: object): Promise<T> {
		const seq = this.seq++;
		const json = JSON.stringify({ seq, type: "request", command, arguments: args });
		this.child.stdin?.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
		return new Promise<T>((resolve, reject) =>
			this.pending.set(seq, { resolve: resolve as (body: never) => void, reject }),
		);
	}

	/** The next event of that name (or a past one not yet taken, when `past` is set). */
	event(name: string, timeoutMs: number, match: (m: Message) => boolean = () => true): Promise<Message> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`no ${name} event in ${timeoutMs} ms`)), timeoutMs);
			this.waiters.push({
				match: (m) => m.event === name && match(m),
				resolve: (m) => {
					clearTimeout(timer);
					resolve(m);
				},
			});
		});
	}

	kill(): void {
		this.child.kill();
	}

	private receive(chunk: Buffer): void {
		this.buffer = Buffer.concat([this.buffer, chunk]);
		for (;;) {
			const end = this.buffer.indexOf("\r\n\r\n");
			if (end < 0) return;
			const length = Number(/Content-Length: (\d+)/i.exec(this.buffer.subarray(0, end).toString())?.[1]);
			if (this.buffer.length < end + 4 + length) return;
			const message = JSON.parse(this.buffer.subarray(end + 4, end + 4 + length).toString()) as Message;
			this.buffer = this.buffer.subarray(end + 4 + length);
			this.dispatch(message);
		}
	}

	private dispatch(message: Message): void {
		if (message.type === "response") {
			const pending = this.pending.get(message.request_seq ?? -1);
			this.pending.delete(message.request_seq ?? -1);
			if (message.success) pending?.resolve((message.body ?? {}) as never);
			else pending?.reject(new Error(`${message.command}: ${message.message ?? "failed"}`));
			return;
		}
		if (message.type !== "event") return;
		this.events.push(message);
		this.onEvent(message);
		const index = this.waiters.findIndex((w) => w.match(message));
		if (index >= 0) this.waiters.splice(index, 1)[0].resolve(message);
	}
}

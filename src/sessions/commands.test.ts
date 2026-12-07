import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type SessionCommand, sendSessionCommand, serveSessionCommands } from "./commands.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

async function serve(handle: (command: SessionCommand) => ReturnType<Parameters<typeof serveSessionCommands>[1]>) {
	const dir = mkdtempSync("/tmp/castro-u-");
	const socket = join(dir, "s.sock");
	const server: Server = await serveSessionCommands(socket, handle);
	cleanups.push(() => {
		server.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return socket;
}

describe("session commands", () => {
	it("answers each command over the socket", async () => {
		const received: SessionCommand[] = [];
		const socket = await serve((command) => {
			received.push(command);
			return { ok: true, said: command.command === "stop" ? "Stopped its run" : "Sent" };
		});
		expect(await sendSessionCommand(socket, { command: "stop" })).toEqual({ ok: true, said: "Stopped its run" });
		expect(await sendSessionCommand(socket, { command: "message", text: "Run the tests" })).toEqual({
			ok: true,
			said: "Sent",
		});
		expect(await sendSessionCommand(socket, { command: "pick-model" })).toEqual({ ok: true, said: "Sent" });
		expect(received).toEqual([
			{ command: "stop" },
			{ command: "message", text: "Run the tests" },
			{ command: "pick-model" },
		]);
	});

	it("refuses an empty message and an unknown command without asking the agent", async () => {
		const socket = await serve(() => {
			throw new Error("asked");
		});
		expect(await sendSessionCommand(socket, { command: "message", text: "  " })).toEqual({
			ok: false,
			error: "A message needs some text",
		});
		expect(await sendSessionCommand(socket, { command: "quit" } as unknown as SessionCommand)).toMatchObject({
			ok: false,
			error: "There is no command quit",
		});
	});

	it("answers anything else a client sends without asking the agent", async () => {
		const socket = await serve(() => {
			throw new Error("asked");
		});
		for (const line of ["null", "42", '"stop"', "{}", "not json"]) {
			const answer = await new Promise<string>((resolve) => {
				const connection = createConnection(socket, () => connection.write(`${line}\n`));
				connection.setEncoding("utf8").once("data", (data: string) => {
					connection.destroy();
					resolve(data.trim());
				});
			});
			expect(JSON.parse(answer), line).toMatchObject({ ok: false });
		}
	});

	it("passes on what the agent failed with", async () => {
		const socket = await serve(() => {
			throw new Error("It is between sessions");
		});
		expect(await sendSessionCommand(socket, { command: "stop" })).toEqual({
			ok: false,
			error: "It is between sessions",
		});
	});

	it("says a session is no longer open, or not answering, rather than failing", async () => {
		expect(await sendSessionCommand("/tmp/castro-no-such.sock", { command: "stop" })).toEqual({
			ok: false,
			error: "It is no longer open",
		});
		const socket = await serve(() => new Promise(() => {}));
		expect(await sendSessionCommand(socket, { command: "stop" }, 200)).toEqual({
			ok: false,
			error: "It is not answering; it may be busy",
		});
	});
});

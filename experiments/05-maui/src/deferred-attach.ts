// Whether a Debug MAUI app on Android, started without a debugger, takes one later: Mono's debugger agent in
// deferred mode (server=y, suspend=n), asked for through the system properties .NET for Android reads at startup.
// It starts the app, waits, then connects through adb forward, does the soft debugger's handshake, asks the VM's
// version and threads, detaches with VM.Dispose, and attaches again. With --start-only it leaves the app running
// with the port forwarded, for attach-client to debug; with --quiet it prints only numbers.
//
//   node src/deferred-attach.ts --serial emulator-5554 --package com.companyname.sampleapp [--wait 15] [--start-only]
import { execFileSync } from "node:child_process";
import { connect, type Socket } from "node:net";
import { parseArgs } from "node:util";

const { values: opts } = parseArgs({
	options: {
		serial: { type: "string" },
		package: { type: "string" },
		port: { type: "string", default: "10000" },
		wait: { type: "string", default: "15" },
		"start-only": { type: "boolean", default: false },
		quiet: { type: "boolean", default: false },
		"sdb-options": { type: "string", default: "" },
	},
});
const serial = opts.serial ?? fail("--serial");
const pkg = opts.package ?? fail("--package");
const port = Number(opts.port);
const adb = (...args: string[]) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" }).trim();
const shell = (...args: string[]) => adb("shell", ...args);
const say = (text: string) => {
	if (!opts.quiet) console.log(text);
};
const number = (name: string, value: number | string | boolean) =>
	console.log(`${name} ${typeof value === "boolean" ? Number(value) : value}`);

async function main(): Promise<void> {
	const yearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
	shell("setprop", "debug.mono.connect", "''");
	shell("setprop", "debug.mono.extra", `debug=127.0.0.1:${port},server=y,timeout=${yearFromNow}`);
	shell(
		"setprop",
		"debug.mono.env",
		`MONO_SDB_ENV_OPTIONS=suspend=n${opts["sdb-options"] ? `,${opts["sdb-options"]}` : ""}`,
	);
	try {
		const activity = shell("cmd", "package", "resolve-activity", "--brief", pkg).split("\n").at(-1) ?? "";
		shell("am", "force-stop", pkg);
		const start = shell("am", "start", "-W", "-n", activity);
		number("start_without_debugger_ms", /TotalTime: (\d+)/.exec(start)?.[1] ?? -1);
		await sleep(Number(opts.wait) * 1000);
		const pid = shell("pidof", pkg);
		// The port is the device's, shared by every app: the listener must be this app's, by its user id.
		const uid = shell("stat", "-c", "%u", `/proc/${pid}`);
		const listeners = shell("cat", "/proc/net/tcp")
			.split("\n")
			.map((line) => line.trim().split(/\s+/))
			.filter(
				(fields) => fields[1]?.endsWith(`:${port.toString(16).toUpperCase().padStart(4, "0")}`) && fields[3] === "0A",
			);
		number(
			"agent_listening",
			listeners.some((fields) => fields[7] === uid),
		);
		number(
			"other_app_listening_on_port",
			listeners.some((fields) => fields[7] !== uid),
		);

		adb("forward", `tcp:${port}`, `tcp:${port}`);
		if (opts["start-only"]) return;
		for (const attempt of [1, 2]) {
			const sdb = await Sdb.connect(port);
			const version = await sdb.command(1, 1);
			const text = version.toString("utf8", 4, 4 + version.readInt32BE(0));
			const major = version.readInt32BE(4 + version.readInt32BE(0));
			const minor = version.readInt32BE(8 + version.readInt32BE(0));
			const threads = await sdb.command(1, 2);
			say(
				`attach ${attempt}: handshake ok, VM "${text}" protocol ${major}.${minor}, ${threads.readInt32BE(0)} threads`,
			);
			number(`attach_${attempt}_handshake`, true);
			await sdb.command(1, 6); // VM.Dispose: detach, leaving the app running
			sdb.close();
			await sleep(1000);
		}
		number("running_after_detach", shell("pidof", pkg) === pid);
		adb("forward", "--remove-all");
	} finally {
		shell("setprop", "debug.mono.extra", "''");
		shell("setprop", "debug.mono.env", "''");
	}
}

class Sdb {
	private buffer = Buffer.alloc(0);
	private id = 1;
	private readonly replies = new Map<number, (data: Buffer) => void>();
	private waiting?: () => void;
	private readonly socket: Socket;

	private constructor(socket: Socket) {
		this.socket = socket;
		socket.on("data", (chunk: Buffer) => {
			this.buffer = Buffer.concat([this.buffer, chunk]);
			this.waiting?.();
			this.parse();
		});
	}

	static async connect(port: number): Promise<Sdb> {
		const socket = connect(port, "127.0.0.1");
		await new Promise<void>((resolve, reject) => socket.once("connect", resolve).once("error", reject));
		const sdb = new Sdb(socket);
		socket.write("DWP-Handshake");
		await sdb.handshake();
		return sdb;
	}

	command(set: number, command: number): Promise<Buffer> {
		const header = Buffer.alloc(11);
		const id = this.id++;
		header.writeInt32BE(11, 0);
		header.writeInt32BE(id, 4);
		header.writeUInt8(0, 8);
		header.writeUInt8(set, 9);
		header.writeUInt8(command, 10);
		this.socket.write(header);
		return new Promise((resolve) => this.replies.set(id, resolve));
	}

	close(): void {
		this.socket.end();
	}

	private async handshake(): Promise<void> {
		while (this.buffer.length < 13) await new Promise<void>((resolve) => (this.waiting = resolve));
		this.waiting = undefined;
		if (this.buffer.toString("ascii", 0, 13) !== "DWP-Handshake") throw new Error("no handshake");
		this.buffer = this.buffer.subarray(13);
		this.parse();
	}

	private parse(): void {
		if (this.waiting) return;
		while (this.buffer.length >= 11) {
			const length = this.buffer.readInt32BE(0);
			if (this.buffer.length < length) return;
			const packet = this.buffer.subarray(0, length);
			this.buffer = this.buffer.subarray(length);
			// Replies carry flag 0x80 and an error code; anything else is an event, such as the VM's start.
			if (packet.readUInt8(8) !== 0x80) continue;
			const error = packet.readInt16BE(9);
			if (error !== 0) throw new Error(`soft debugger error ${error}`);
			this.replies.get(packet.readInt32BE(4))?.(packet.subarray(11));
		}
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function fail(what: string): never {
	throw new Error(`missing ${what}`);
}

await main();

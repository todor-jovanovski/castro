// castro __phone-run: a MAUI app's run on a phone (docs/phase-4-plan.md's step 5), the command of its run
// configuration (src/runs/sources/maui.ts). It builds and installs the app on the device the run file names, or else
// the one running, starts it, and stays while the app runs, printing the app's log, so the run's pane and log are the
// app's and the run ends when the app does; stopping the run stops the app.
//
// It writes what the debugger attaches by into the run's folder (PHONE_FILE), as nvim/lua/castro/debug.lua reads it:
//   - Android: the app starts with Mono's debugger agent listening on a port of its own, which adb forwards to the Mac,
//     so the debugger attaches to it at any time, as to every other run, and leaves it running when it detaches. The
//     system properties that set the agent up are cleared once the app has read them, so no other app takes them.
//   - iOS: an app's runtime takes a debugger only as it starts, so attaching starts the app again, connecting to the
//     debugger; the debugger writes DEBUG_REQUEST_FILE and sends SIGUSR2, and the app starts again for it.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { arch } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { liveRecord, readJson, writeJson } from "../runs/records.ts";
import { RUN_FOLDER_VARIABLE } from "../runs/wrapper.ts";
import { AndroidDevice, androidDevices, androidTools, deviceQuote, startEmulator } from "./android.ts";
import { type Device, findDevice } from "./devices.ts";
import { checked, exec } from "./exec.ts";
import { bootSimulator, iPhones, simulators } from "./ios.ts";

/** What a phone run writes for the debugger, in its run's folder. */
export const PHONE_FILE = "phone.json";
/** What the debugger writes to have an iOS app start again for it. */
export const DEBUG_REQUEST_FILE = "phone-debug.json";

export interface PhoneRecord {
	platform: "android" | "ios";
	device: { id: string; name: string; kind: Device["kind"] };
	/** The app's package or bundle id. */
	app: string;
	/** The runner's process id, which the debugger signals. */
	runner: number;
	/** The app's process id on the device, where it is known. */
	pid?: number;
	/** How the debugger reaches the app's agent: it connects to one listening, listens for the app, or connects to one waiting. */
	mode: "connect" | "listen" | "handshake";
	/** The port the debugger connects to or listens on, on the Mac. */
	port: number;
	/** The host the debugger connects to, where it is not the Mac itself, as an iPhone's tunnel address. */
	host?: string;
	/** Whether attaching starts the app again. */
	restart: boolean;
	/** The folder of the app's assemblies, which tells the debugger the project's own code. */
	assemblies: string;
	/** Why the debugger cannot attach, where it cannot. */
	unsupported?: string;
	/** How often the app started in this run. */
	generation: number;
}

interface Options {
	platform: "android" | "ios";
	project: string;
	framework: string;
	device?: string;
}

const say = (line: string) => process.stdout.write(`[castro] ${line}\n`);

/** The signals that stop a run: the wrapper's SIGTERM, Ctrl+C in its pane, and its pane closing. */
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

export async function phoneRun(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const { values, positionals } = parseArgs({
		args: [...args],
		allowPositionals: true,
		options: { project: { type: "string" }, framework: { type: "string" }, device: { type: "string" } },
	});
	const platform = positionals[0];
	if ((platform !== "android" && platform !== "ios") || !values.project || !values.framework) {
		throw new Error(
			"Usage: castro __phone-run android|ios --project <project> --framework <framework> [--device <device>]",
		);
	}
	const options: Options = {
		platform,
		// Its real path: MSBuild finds a project's files twice when it is named through a link, as /var is /private/var.
		project: realpathSync(resolve(values.project)),
		framework: values.framework,
		...(values.device ? { device: values.device } : {}),
	};
	const runDir = env[RUN_FOLDER_VARIABLE];
	if (runDir) {
		rmSync(join(runDir, PHONE_FILE), { force: true });
		rmSync(join(runDir, DEBUG_REQUEST_FILE), { force: true });
	}
	if (platform === "android") await runAndroid(options, runDir);
	else await runIos(options, runDir);
}

/** The device to run on: the one named, started if it is off, or else the one of the platform that runs. */
async function chooseDevice(platform: "android" | "ios", wanted: string | undefined): Promise<Device> {
	const tools = androidTools();
	const devices =
		platform === "android"
			? tools
				? await androidDevices(exec, tools)
				: []
			: [...(await simulators(exec)), ...(await iPhones(exec))];
	if (platform === "android" && !tools)
		throw new Error("adb is not installed; install Android's SDK, as MAUI's workload needs it");
	if (wanted) {
		const device = findDevice(devices, wanted);
		if (device.platform !== platform) throw new Error(`${device.name} is not an ${platform} device`);
		if (device.state === "unavailable")
			throw new Error(`${device.name} cannot be used: ${device.detail ?? "it is not ready"}`);
		if (device.state === "running") return device;
		say(`starting ${device.name}`);
		if (platform === "android" && tools) {
			const serial = await startEmulator(exec, tools, device.id, say);
			return { ...device, id: serial, state: "running" };
		}
		await bootSimulator(exec, device.id);
		return { ...device, state: "running" };
	}
	const running = devices.filter((device) => device.state === "running");
	const where =
		'name one with device in the run file, as [runs."dotnet:App/android"] device = "…"; ui devices lists them';
	if (running.length === 1) return running[0] as Device;
	if (running.length === 0) throw new Error(`No ${platform} device runs; start one with ui devices, or ${where}`);
	throw new Error(`Several ${platform} devices run (${running.map((device) => device.name).join(", ")}); ${where}`);
}

/** Runs dotnet in the pane, so its output is the run's, and fails with its status. */
function dotnet(args: string[], cwd: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<void> {
	say(`dotnet ${args.join(" ")}`);
	return new Promise((resolve, reject) => {
		const child = spawn("dotnet", args, { cwd, stdio: "inherit", env: { ...process.env, ...extraEnv } });
		child.once("error", (error) =>
			reject(new Error(`dotnet did not start: ${error.message}; is the .NET SDK installed?`)),
		);
		child.once("exit", (code) =>
			code === 0 ? resolve() : reject(new Error(`dotnet ${args[0]} ended with status ${code}`)),
		);
	});
}

/** MSBuild's values of a project's properties for a target framework. */
async function properties(options: Options, names: string[], extra: string[] = []): Promise<Record<string, string>> {
	const output = await checked(
		exec,
		"dotnet",
		[
			"msbuild",
			options.project,
			...names.map((name) => `-getProperty:${name}`),
			`-p:TargetFramework=${options.framework}`,
			...extra,
		],
		{ cwd: dirname(options.project), timeoutMs: 120_000 },
	);
	const parsed = JSON.parse(output.slice(output.indexOf("{"))) as { Properties?: Record<string, string> };
	return parsed.Properties ?? {};
}

/** A port for an app's debugger, the same each run where it is free, so a forward left behind belongs to the app. */
async function portFor(app: string, taken: (port: number) => Promise<boolean>): Promise<number> {
	const start = 10_000 + (createHash("sha256").update(app).digest().readUInt16BE(0) % 5000);
	for (let port = start; port < start + 200; port += 1) {
		if (!(await macPortFree(port))) continue;
		if (await taken(port)) continue;
		return port;
	}
	throw new Error("No port near 10000 is free for the app's debugger");
}

function macPortFree(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
	});
}

async function runAndroid(options: Options, runDir: string | undefined): Promise<void> {
	const tools = androidTools();
	if (!tools) throw new Error("adb is not installed");
	const device = await chooseDevice("android", options.device);
	const android = new AndroidDevice(exec, tools.adb, device.id);
	say(`building and installing on ${device.name} (${device.id})`);
	await dotnet(
		["build", options.project, "-t:Install", "-f", options.framework, `-p:AdbTarget=-s ${device.id}`],
		dirname(options.project),
	);
	const props = await properties(options, ["ApplicationId", "OutputPath"]);
	const app = props.ApplicationId;
	if (!app) throw new Error(`${basename(options.project)} names no ApplicationId for ${options.framework}`);
	const assemblies = resolve(dirname(options.project), props.OutputPath ?? "");
	const uid = /uid:(\d+)/.exec(await android.shell(`cmd package list packages -U ${deviceQuote(app)}`))?.[1];
	const port = await portFor(app, async (candidate) => {
		const listeners = await listenersOn(android, candidate);
		return listeners.some((owner) => owner !== uid);
	});
	await android.stop(app);
	// A stop of the run while the app starts clears the agent's settings first, so no other app starts with them, and
	// stops the app, as a stop once it runs does.
	const stopStarting = () =>
		void clearDebugProperties(android)
			.then(() => android.stop(app))
			.then(() => android.adb(["forward", "--remove", `tcp:${port}`]))
			.catch(() => undefined)
			.finally(() => process.exit(0));
	for (const signal of STOP_SIGNALS) process.once(signal, stopStarting);
	// The agent listens until the time given, in seconds since the epoch on the device's clock; the app reads the
	// properties as it starts, and they are cleared once it has.
	const now = Number((await android.shell("date +%s")).trim()) || Math.floor(Date.now() / 1000);
	await android.shell(
		`setprop debug.mono.extra ${deviceQuote(`debug=127.0.0.1:${port},server=y,timeout=${now + 315_360_000}`)}`,
	);
	await android.shell(`setprop debug.mono.env ${deviceQuote("MONO_SDB_ENV_OPTIONS=suspend=n")}`);
	const pid = await startWithAgent(android, app, port).finally(() => clearDebugProperties(android));
	for (const signal of STOP_SIGNALS) process.off(signal, stopStarting);
	const record: PhoneRecord = {
		platform: "android",
		device: { id: device.id, name: device.name, kind: device.kind },
		app,
		runner: process.pid,
		pid,
		mode: "connect",
		port,
		restart: false,
		assemblies,
		generation: 1,
	};
	if (runDir) writeJson(join(runDir, PHONE_FILE), record);
	say(`${app} runs on ${device.name}, process ${pid}; the debugger attaches on port ${port}`);
	await followAndroid(android, app, pid, port, runDir);
}

/**
 * Starts the app, which reads the agent's settings as it starts, and answers with its process once its agent listens;
 * the settings are the caller's to clear, whatever happens, so no other app starts with them.
 */
async function startWithAgent(android: AndroidDevice, app: string, port: number): Promise<number> {
	await android.launch(app);
	await android.adb(["forward", `tcp:${port}`, `tcp:${port}`]);
	const pid = await waitFor(() => android.pidOf(app), 30_000);
	if (!pid) throw new Error(`${app} did not start on ${android.serial}`);
	await waitFor(async () => ((await listenersOn(android, port)).length > 0 ? true : undefined), 20_000);
	return pid;
}

/** The uids of the processes listening on a port of the device, from /proc/net/tcp, which is the whole device's. */
async function listenersOn(android: AndroidDevice, port: number): Promise<string[]> {
	const table = await android.shell("cat /proc/net/tcp /proc/net/tcp6 2>/dev/null").catch(() => "");
	const hex = port.toString(16).toUpperCase().padStart(4, "0");
	const owners: string[] = [];
	for (const line of table.split("\n")) {
		const columns = line.trim().split(/\s+/);
		// The local address, then the state, 0A for listening, and the uid in the eighth column.
		if (columns[1]?.endsWith(`:${hex}`) && columns[3] === "0A" && columns[7]) owners.push(columns[7]);
	}
	return owners;
}

async function clearDebugProperties(android: AndroidDevice): Promise<void> {
	for (const property of ["debug.mono.extra", "debug.mono.env"]) {
		await android.shell(`setprop ${property} ''`).catch(() => "");
	}
}

async function waitFor<T>(check: () => Promise<T | undefined>, ms: number): Promise<T | undefined> {
	const deadline = Date.now() + ms;
	for (;;) {
		const found = await check().catch(() => undefined);
		if (found !== undefined) return found;
		if (Date.now() > deadline) return undefined;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

/**
 * Prints the app's log until it ends, and keeps the device reaching the project's other runs at the same ports; a stop
 * of the run stops the app.
 */
async function followAndroid(
	android: AndroidDevice,
	app: string,
	pid: number,
	port: number,
	runDir: string | undefined,
): Promise<void> {
	const tools = androidTools();
	const logcat = spawn(tools?.adb ?? "adb", ["-s", android.serial, "logcat", "-v", "time", `--pid=${pid}`], {
		stdio: ["ignore", "inherit", "inherit"],
	});
	const stop = async () => {
		logcat.kill();
		await android.stop(app).catch(() => undefined);
		await android.adb(["forward", "--remove", `tcp:${port}`]).catch(() => undefined);
		process.exit(0);
	};
	for (const signal of STOP_SIGNALS) process.once(signal, () => void stop());
	// Gone twice in a row, so a moment the device does not answer ends nothing.
	let gone = 0;
	while (gone < 2) {
		await reverseRuns(android, runDir).catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 3000));
		const now = await android.pidOf(app).catch(() => pid);
		gone = now === pid ? 0 : gone + 1;
	}
	logcat.kill();
	await android.adb(["forward", "--remove", `tcp:${port}`]).catch(() => undefined);
	say(`${app} ended on the device`);
}

/** Lets the device reach the project's other runs, the servers its app talks to, at the same ports of localhost. */
async function reverseRuns(android: AndroidDevice, runDir: string | undefined): Promise<void> {
	if (!runDir) return;
	const ports = new Set<number>();
	const place = dirname(runDir);
	for (const entry of existsSync(place) ? readdirSync(place) : []) {
		const dir = join(place, entry);
		if (dir === runDir || !statSync(dir).isDirectory()) continue;
		const ready = liveRecord(dir)?.ready;
		if (!ready) continue;
		if ("port" in ready) ports.add(ready.port);
		if ("url" in ready) {
			const url = new URL(ready.url);
			if (["localhost", "127.0.0.1"].includes(url.hostname))
				ports.add(Number(url.port || (url.protocol === "https:" ? 443 : 80)));
		}
	}
	if (ports.size === 0) return;
	const reversed = new Set(await android.reversed().catch(() => []));
	for (const port of ports) {
		if (reversed.has(port)) continue;
		await android.reverse(port).catch(() => undefined);
		say(`the device reaches the Mac's port ${port} at its own localhost:${port}`);
	}
}

async function runIos(options: Options, runDir: string | undefined): Promise<void> {
	const device = await chooseDevice("ios", options.device);
	const simulator = device.kind === "simulator";
	const runtime = simulator ? `iossimulator-${arch() === "arm64" ? "arm64" : "x64"}` : "ios-arm64";
	say(`building for ${device.name} (${device.id})`);
	await dotnet(
		["build", options.project, "-f", options.framework, `-p:RuntimeIdentifier=${runtime}`],
		dirname(options.project),
	);
	const props = await properties(options, ["OutputPath", "AssemblyName"], [`-p:RuntimeIdentifier=${runtime}`]);
	const output = resolve(dirname(options.project), props.OutputPath ?? "");
	const bundle = appBundle(output, props.AssemblyName);
	const app = (
		await checked(exec, "/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", join(bundle, "Info.plist")])
	).trim();
	say(`installing ${app} on ${device.name}`);
	if (simulator) await checked(exec, "xcrun", ["simctl", "install", device.id, bundle], { timeoutMs: 300_000 });
	else
		await checked(exec, "xcrun", ["devicectl", "device", "install", "app", "--device", device.id, bundle], {
			timeoutMs: 600_000,
		});

	const port = await portFor(app, async () => false);
	let generation = 0;
	let debugging = false;
	let child: ChildProcess | undefined;
	let stopping = false;
	const launch = () => {
		generation += 1;
		const debugEnv: Record<string, string> = debugging
			? simulator
				? {
						__XAMARIN_DEBUG_HOSTS__: "127.0.0.1",
						__XAMARIN_DEBUG_PORT__: String(port),
						__XAMARIN_DEBUG_CONNECTION_TIMEOUT__: "10",
					}
				: {
						__XAMARIN_DEBUG_MODE__: "usb",
						__XAMARIN_DEBUG_PORT__: String(port),
						__XAMARIN_DEBUG_CONNECTION_TIMEOUT__: "30",
					}
			: {};
		const args = simulator
			? ["simctl", "launch", "--console-pty", "--terminate-running-process", device.id, app]
			: [
					"devicectl",
					"device",
					"process",
					"launch",
					"--console",
					"--terminate-existing",
					"--device",
					device.id,
					...(Object.keys(debugEnv).length > 0 ? ["--environment-variables", JSON.stringify(debugEnv)] : []),
					app,
				];
		const env = simulator
			? {
					...process.env,
					...Object.fromEntries(Object.entries(debugEnv).map(([name, value]) => [`SIMCTL_CHILD_${name}`, value])),
				}
			: process.env;
		const started = spawn("xcrun", args, { stdio: ["ignore", "inherit", "inherit"], env });
		child = started;
		const record: PhoneRecord = {
			platform: "ios",
			device: { id: device.id, name: device.name, kind: device.kind },
			app,
			runner: process.pid,
			mode: simulator ? "listen" : "handshake",
			port,
			restart: true,
			assemblies: bundle,
			generation,
			...(simulator
				? {}
				: { unsupported: "Castro does not debug an app on an iPhone yet; run it on a simulator to debug it" }),
		};
		if (runDir) writeJson(join(runDir, PHONE_FILE), record);
		say(`${app} runs on ${device.name}${debugging ? ", started for the debugger" : ""}`);
		started.once("exit", () => {
			if (child !== started || stopping) return;
			say(`${app} ended on the device`);
			process.exit(0);
		});
	};
	// The debugger asks for the app to start again, connecting to it as it starts.
	process.on("SIGUSR2", () => {
		const asked = runDir ? readJson<{ port?: number }>(join(runDir, DEBUG_REQUEST_FILE)) : undefined;
		if (!asked) return;
		if (runDir) rmSync(join(runDir, DEBUG_REQUEST_FILE), { force: true });
		debugging = true;
		const previous = child;
		child = undefined;
		previous?.kill("SIGTERM");
		launch();
	});
	const stop = async () => {
		stopping = true;
		child?.kill("SIGTERM");
		if (simulator) await exec("xcrun", ["simctl", "terminate", device.id, app], { timeoutMs: 20_000 });
		process.exit(0);
	};
	for (const signal of STOP_SIGNALS) process.once(signal, () => void stop());
	launch();
	await new Promise(() => {});
}

/** The app a build made: the assembly's .app in the output folder, or its only one. */
function appBundle(output: string, assemblyName: string | undefined): string {
	const named = assemblyName ? join(output, `${assemblyName}.app`) : undefined;
	if (named && existsSync(named)) return named;
	const apps = existsSync(output) ? readdirSync(output).filter((entry) => entry.endsWith(".app")) : [];
	if (apps.length === 1) return join(output, apps[0] as string);
	throw new Error(`The build made no app in ${output}`);
}

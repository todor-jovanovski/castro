// Android emulators and phones through adb, from the Android SDK MAUI already uses (docs/phase-4-plan.md's step 5):
// listing and starting them, reading the screen with uiautomator, input, screenshots, the app's log by its process,
// deep links, and the ports a run's app reaches the Mac by.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findExecutable } from "../processes.ts";
import type { Device } from "./devices.ts";
import { checked, type Exec } from "./exec.ts";
import { parseAndroidDump, type ScreenElement } from "./screen.ts";

export interface AndroidTools {
	adb: string;
	/** The emulator, which starts AVDs, where the SDK has it. */
	emulator?: string;
}

/** The Android SDK: where ANDROID_HOME or ANDROID_SDK_ROOT says, or where Android Studio and MAUI put it. */
export function androidSdk(env: NodeJS.ProcessEnv = process.env): string | undefined {
	const candidates = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(homedir(), "Library", "Android", "sdk")];
	return candidates.find((dir): dir is string => Boolean(dir) && existsSync(dir as string));
}

/** adb and the emulator of the Android SDK, or adb on the PATH; undefined without adb. */
export function androidTools(env: NodeJS.ProcessEnv = process.env): AndroidTools | undefined {
	const sdk = androidSdk(env);
	const adb =
		sdk && existsSync(join(sdk, "platform-tools", "adb"))
			? join(sdk, "platform-tools", "adb")
			: findExecutable("adb", env.PATH);
	if (!adb) return undefined;
	const emulator = sdk && existsSync(join(sdk, "emulator", "emulator")) ? join(sdk, "emulator", "emulator") : undefined;
	return { adb, ...(emulator ? { emulator } : {}) };
}

/** A string as the device's shell reads one word, since adb shell joins its arguments into one command line. */
export function deviceQuote(text: string): string {
	return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** The devices adb sees, and the AVDs that are not running. */
export async function androidDevices(run: Exec, tools: AndroidTools): Promise<Device[]> {
	const listed = await checked(run, tools.adb, ["devices", "-l"], { timeoutMs: 10_000 });
	const devices: Device[] = [];
	const runningAvds = new Set<string>();
	for (const line of listed.split("\n").slice(1)) {
		const [serial, state, ...rest] = line.trim().split(/\s+/);
		if (!serial || !state) continue;
		const field = (name: string) => rest.find((part) => part.startsWith(`${name}:`))?.slice(name.length + 1);
		const emulator = serial.startsWith("emulator-");
		let name = field("model")?.replaceAll("_", " ") ?? serial;
		if (emulator && state === "device") {
			const avd = (await run(tools.adb, ["-s", serial, "emu", "avd", "name"], { timeoutMs: 5000 })).stdout
				.toString("utf8")
				.split("\n")[0]
				?.trim();
			if (avd) {
				name = avd;
				runningAvds.add(avd);
			}
		}
		const usable = state === "device";
		devices.push({
			id: serial,
			name,
			platform: "android",
			kind: emulator ? "emulator" : "phone",
			state: usable ? "running" : "unavailable",
			...(usable ? {} : { detail: state === "unauthorized" ? "allow USB debugging on the phone" : state }),
		});
	}
	if (tools.emulator) {
		const avds = await run(tools.emulator, ["-list-avds"], { timeoutMs: 10_000 });
		for (const avd of avds.stdout.toString("utf8").split("\n")) {
			const name = avd.trim();
			if (!name || name.startsWith("INFO") || runningAvds.has(name)) continue;
			devices.push({ id: name, name, platform: "android", kind: "emulator", state: "off" });
		}
	}
	return devices;
}

const BOOT_MS = 240_000;

/** Starts an AVD, detached so it outlives the agent, and answers with its serial once Android has started. */
export async function startEmulator(
	run: Exec,
	tools: AndroidTools,
	avd: string,
	progress: (line: string) => void,
): Promise<string> {
	if (!tools.emulator) throw new Error("The Android SDK has no emulator; install it with Android Studio's SDK Manager");
	const child = spawn(tools.emulator, ["-avd", avd, "-no-boot-anim"], { detached: true, stdio: "ignore" });
	child.unref();
	progress(`starting the emulator ${avd}`);
	const deadline = Date.now() + BOOT_MS;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 2000));
		if (child.exitCode !== null)
			throw new Error(`The emulator ${avd} ended as it started, with status ${child.exitCode}`);
		const devices = await androidDevices(run, { adb: tools.adb });
		const started = devices.find(
			(device) => device.kind === "emulator" && device.name === avd && device.state === "running",
		);
		if (!started) continue;
		const booted = await run(tools.adb, ["-s", started.id, "shell", "getprop", "sys.boot_completed"], {
			timeoutMs: 5000,
		});
		if (booted.stdout.toString("utf8").trim() === "1") return started.id;
	}
	throw new Error(`The emulator ${avd} did not start within ${BOOT_MS / 1000} s`);
}

/** The keys press takes, as Android's key codes. */
const KEYS: Record<string, number> = {
	enter: 66,
	return: 66,
	escape: 111,
	back: 4,
	tab: 61,
	backspace: 67,
	delete: 112,
	arrowup: 19,
	arrowdown: 20,
	arrowleft: 21,
	arrowright: 22,
	home: 3,
	space: 62,
	pageup: 92,
	pagedown: 93,
	menu: 82,
	appswitch: 187,
	search: 84,
};

export function androidKey(key: string): number {
	const code = KEYS[key.toLowerCase()];
	if (code === undefined) {
		throw new Error(`Android takes no key ${key}; press takes ${Object.keys(KEYS).join(", ")}`);
	}
	return code;
}

/** One Android device by its serial. */
export class AndroidDevice {
	readonly #run: Exec;
	readonly #adb: string;
	readonly serial: string;

	constructor(run: Exec, adb: string, serial: string) {
		this.#run = run;
		this.#adb = adb;
		this.serial = serial;
	}

	adb(args: readonly string[], timeoutMs = 30_000): Promise<string> {
		return checked(this.#run, this.#adb, ["-s", this.serial, ...args], { timeoutMs });
	}

	shell(command: string, timeoutMs = 30_000): Promise<string> {
		return this.adb(["shell", command], timeoutMs);
	}

	/** The screen's elements, from uiautomator's dump of every window. */
	async screen(): Promise<ScreenElement[]> {
		// uiautomator reads the screen once it has not changed for a second, within ten; an app that keeps redrawing, as
		// an animation does, may need a few tries.
		let said = "";
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const dump = await this.adb(["exec-out", "uiautomator", "dump", "/dev/tty"], 30_000);
			const start = dump.indexOf("<?xml");
			if (start >= 0) return parseAndroidDump(dump.slice(start));
			said = dump.trim().split("\n")[0] ?? "";
			if (!/idle state/.test(said)) break;
		}
		if (/idle state/.test(said)) {
			throw new Error(
				"The screen never stopped changing for uiautomator to read it, as when an app keeps animating; screenshot shows it",
			);
		}
		throw new Error(`uiautomator read no screen: ${said}`);
	}

	tap(x: number, y: number): Promise<string> {
		return this.shell(`input tap ${x} ${y}`);
	}

	longPress(x: number, y: number): Promise<string> {
		return this.shell(`input swipe ${x} ${y} ${x} ${y} 800`);
	}

	swipe(from: { x: number; y: number }, to: { x: number; y: number }, ms = 300): Promise<string> {
		return this.shell(`input swipe ${from.x} ${from.y} ${to.x} ${to.y} ${ms}`);
	}

	keys(codes: readonly number[]): Promise<string> {
		return this.shell(`input keyevent ${codes.join(" ")}`);
	}

	/** Types into the focused field; input text takes ASCII alone, with %s for a space. */
	async type(text: string): Promise<void> {
		if (text === "") return;
		if (/[^\x20-\x7e]/.test(text)) {
			throw new Error("Android's input types ASCII alone; set other text another way, as through the app");
		}
		for (const part of text.match(/.{1,200}/g) ?? []) {
			await this.shell(`input text ${deviceQuote(part.replaceAll("%", "\\%").replaceAll(" ", "%s"))}`);
		}
	}

	async screenshot(): Promise<Buffer> {
		const result = await this.#run(this.#adb, ["-s", this.serial, "exec-out", "screencap", "-p"], {
			timeoutMs: 20_000,
		});
		if (result.code !== 0 || result.stdout.length === 0) throw new Error(`screencap failed: ${result.stderr.trim()}`);
		return result.stdout;
	}

	/** The process id of an app's main process, if it runs; an error when the device does not answer. */
	async pidOf(app: string): Promise<number | undefined> {
		const result = await this.#run(this.#adb, ["-s", this.serial, "shell", "pidof", app], { timeoutMs: 10_000 });
		const output = result.stdout.toString("utf8").trim();
		// pidof fails, saying nothing, when no process has the name; adb fails louder when the device is gone.
		if (result.code !== 0 && (output !== "" || result.stderr.trim() !== "" || result.code !== 1)) {
			throw new Error(`${this.serial} did not answer: ${result.stderr.trim() || `status ${result.code}`}`);
		}
		const pid = Number(output.split(/\s+/)[0]);
		return Number.isInteger(pid) && pid > 0 ? pid : undefined;
	}

	/** The app in front, by its package. */
	async foreground(): Promise<string | undefined> {
		const activities = await this.shell("dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity'");
		return /\s([\w.]+)\/[\w.$]+/.exec(activities)?.[1];
	}

	/** The activity that starts an app, as its launcher would. */
	async launcherActivity(app: string): Promise<string> {
		const resolved = await this.shell(`cmd package resolve-activity --brief ${deviceQuote(app)}`);
		const activity = resolved.trim().split("\n").at(-1)?.trim() ?? "";
		if (!activity.includes("/"))
			throw new Error(`${app} is not installed on ${this.serial}, or has no activity to start`);
		return activity;
	}

	async launch(app: string, restart = false): Promise<void> {
		const activity = await this.launcherActivity(app);
		await this.shell(`am start ${restart ? "-S " : ""}-W -n ${deviceQuote(activity)}`);
	}

	async stop(app: string): Promise<void> {
		await this.shell(`am force-stop ${deviceQuote(app)}`);
	}

	/** Opens a deep link, in an app of its own if it names one. */
	async openUrl(url: string, app?: string): Promise<void> {
		const output = await this.shell(
			`am start -W -a android.intent.action.VIEW -d ${deviceQuote(url)}${app ? ` ${deviceQuote(app)}` : ""}`,
		);
		if (/Error:|No Activity found/.test(output))
			throw new Error(
				output
					.trim()
					.split("\n")
					.find((line) => /Error/.test(line)) ?? output.trim(),
			);
	}

	/**
	 * An app process's log since a time on the device's clock, in seconds since the epoch, or its last lines; with the
	 * time of its last line, for the next read.
	 */
	async logs(pid: number, since?: number): Promise<{ lines: string[]; last?: number }> {
		const range = since === undefined ? ["-t", "200"] : ["-T", since.toFixed(3)];
		const output = await this.adb(["logcat", "-d", "-v", "epoch", `--pid=${pid}`, ...range], 20_000);
		const lines: string[] = [];
		let last = since;
		for (const line of output.split("\n")) {
			const match = /^\s*(\d+\.\d+)\s+(.*)$/.exec(line);
			if (!match) continue;
			const time = Number(match[1]);
			if (since !== undefined && time <= since) continue;
			last = time;
			lines.push(match[2] as string);
		}
		return { lines, ...(last === undefined ? {} : { last }) };
	}

	/** Lets the device reach a port of the Mac at the same port of its own localhost. */
	reverse(port: number): Promise<string> {
		return this.adb(["reverse", `tcp:${port}`, `tcp:${port}`]);
	}

	/** The ports the device reaches the Mac by, from adb reverse. */
	async reversed(): Promise<number[]> {
		const listed = await this.adb(["reverse", "--list"]);
		return [...listed.matchAll(/tcp:(\d+)\s+tcp:\d+/g)].map((match) => Number(match[1]));
	}
}

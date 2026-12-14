// iOS simulators through Xcode's simctl and iPhones through devicectl, with AXe for their screens
// (docs/phase-4-plan.md's step 5): listing and starting them, installing and starting apps, deep links, the screen as
// AXe's accessibility tree, input, screenshots, and a simulator app's log.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Device } from "./devices.ts";
import { checked, type Exec } from "./exec.ts";
import { parseAxeTree, type ScreenElement } from "./screen.ts";

interface SimctlDevice {
	udid: string;
	name: string;
	state: string;
	isAvailable?: boolean;
}

/** The simulators Xcode has, by the runtime each runs, newest runtime first. */
export async function simulators(run: Exec): Promise<Device[]> {
	const result = await run("xcrun", ["simctl", "list", "devices", "available", "--json"], { timeoutMs: 20_000 });
	if (result.code !== 0) return [];
	const listed = JSON.parse(result.stdout.toString("utf8")) as { devices: Record<string, SimctlDevice[]> };
	const runtimes = Object.keys(listed.devices).sort((a, b) => runtimeOrder(b) - runtimeOrder(a));
	const devices: Device[] = [];
	for (const runtime of runtimes) {
		const system = runtime.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, "").replace(/-(\d+)-(\d+)$/, " $1.$2");
		if (!system.startsWith("iOS")) continue;
		for (const simulator of listed.devices[runtime] ?? []) {
			devices.push({
				id: simulator.udid,
				name: simulator.name,
				platform: "ios",
				kind: "simulator",
				state: simulator.state === "Booted" ? "running" : "off",
				detail: system,
			});
		}
	}
	return devices;
}

function runtimeOrder(runtime: string): number {
	const [major, minor] = (/(\d+)-(\d+)$/.exec(runtime) ?? []).slice(1).map(Number);
	return (major ?? 0) * 100 + (minor ?? 0);
}

interface DevicectlDevice {
	identifier: string;
	connectionProperties: { tunnelState?: string; transportType?: string; pairingState?: string };
	deviceProperties: { name: string; osVersionNumber?: string; developerModeStatus?: string };
	hardwareProperties: { platform?: string; udid?: string; marketingName?: string; productType?: string };
}

/** The iPhones and iPads Xcode knows, by their UDIDs: those connected can run apps. */
export async function iPhones(run: Exec): Promise<Device[]> {
	const dir = mkdtempSync(join(tmpdir(), "castro-devicectl-"));
	try {
		const output = join(dir, "devices.json");
		const result = await run("xcrun", ["devicectl", "list", "devices", "--quiet", "--json-output", output], {
			timeoutMs: 30_000,
		});
		if (result.code !== 0) return [];
		const listed = JSON.parse(readFileSync(output, "utf8")) as { result: { devices: DevicectlDevice[] } };
		return listed.result.devices
			.filter((device) => device.hardwareProperties.platform === "iOS")
			.map((device) => {
				const transport = device.connectionProperties.transportType;
				const connected =
					transport === "wired" ||
					transport === "localNetwork" ||
					device.connectionProperties.tunnelState === "connected";
				const developerMode = device.deviceProperties.developerModeStatus;
				const model = device.hardwareProperties.marketingName ?? device.hardwareProperties.productType ?? "iPhone";
				const system = device.deviceProperties.osVersionNumber ? `iOS ${device.deviceProperties.osVersionNumber}` : "";
				const why = !connected
					? "not connected"
					: developerMode === "disabled"
						? "turn on Developer Mode in Settings, Privacy & Security"
						: "";
				return {
					id: device.hardwareProperties.udid ?? device.identifier,
					name: device.deviceProperties.name,
					platform: "ios" as const,
					kind: "phone" as const,
					state: connected && developerMode !== "disabled" ? ("running" as const) : ("unavailable" as const),
					detail: [model, system, why].filter(Boolean).join(", "),
				};
			});
	} catch {
		return [];
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Boots a simulator, without Simulator's window, and answers once it has started. */
export async function bootSimulator(run: Exec, udid: string): Promise<void> {
	const booted = await run("xcrun", ["simctl", "boot", udid], { timeoutMs: 120_000 });
	const said = booted.stderr;
	if (booted.code !== 0 && !/current state: Booted/.test(said))
		throw new Error(`The simulator did not boot: ${said.trim()}`);
	await checked(run, "xcrun", ["simctl", "bootstatus", udid, "-b"], { timeoutMs: 240_000 });
}

/** The keys press takes, as the HID usage codes AXe sends. */
const KEYS: Record<string, number> = {
	enter: 40,
	return: 40,
	escape: 41,
	backspace: 42,
	delete: 76,
	tab: 43,
	space: 44,
	arrowright: 79,
	arrowleft: 80,
	arrowdown: 81,
	arrowup: 82,
	pageup: 75,
	pagedown: 78,
};

export function iosKey(key: string): number {
	const code = KEYS[key.toLowerCase()];
	if (code === undefined)
		throw new Error(`iOS takes no key ${key}; press takes ${[...Object.keys(KEYS), "home"].join(", ")}`);
	return code;
}

/** One simulator or iPhone by its UDID, driven by AXe, with simctl or devicectl for its apps. */
export class IosDevice {
	readonly #run: Exec;
	readonly #axe: string;
	readonly udid: string;
	readonly simulator: boolean;

	constructor(run: Exec, axe: string, udid: string, simulator: boolean) {
		this.#run = run;
		this.#axe = axe;
		this.udid = udid;
		this.simulator = simulator;
	}

	axe(args: readonly string[], timeoutMs = 30_000): Promise<string> {
		return checked(this.#run, this.#axe, [...args, "--udid", this.udid], { timeoutMs });
	}

	async screen(): Promise<ScreenElement[]> {
		return parseAxeTree(await this.axe(["describe-ui", "--minimal-keys"], 30_000));
	}

	tap(x: number, y: number): Promise<string> {
		return this.axe(["tap", "-x", String(x), "-y", String(y)]);
	}

	doubleTap(x: number, y: number): Promise<string> {
		return this.axe(["tap", "-x", String(x), "-y", String(y), "--count", "2"]);
	}

	longPress(x: number, y: number): Promise<string> {
		return this.axe(["tap", "-x", String(x), "-y", String(y), "--hold", "1"]);
	}

	swipe(from: { x: number; y: number }, to: { x: number; y: number }): Promise<string> {
		return this.axe([
			"swipe",
			"--start-x",
			String(from.x),
			"--start-y",
			String(from.y),
			"--end-x",
			String(to.x),
			"--end-y",
			String(to.y),
		]);
	}

	type(text: string): Promise<string> {
		return this.axe(["type", text]);
	}

	key(code: number): Promise<string> {
		return this.axe(["key", String(code)]);
	}

	/** Clears the focused field: selects its text and deletes it. */
	async clearField(): Promise<void> {
		await this.axe(["key-combo", "--modifiers", "227", "--key", "4"]);
		await this.key(42);
	}

	home(): Promise<string> {
		return this.axe(["button", "home"]);
	}

	async screenshot(): Promise<Buffer> {
		const dir = mkdtempSync(join(tmpdir(), "castro-screenshot-"));
		try {
			const file = join(dir, "screen.png");
			await this.axe(["screenshot", "--output", file], 30_000);
			return readFileSync(file);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	async install(app: string): Promise<void> {
		if (this.simulator)
			await checked(this.#run, "xcrun", ["simctl", "install", this.udid, app], { timeoutMs: 300_000 });
		else
			await checked(this.#run, "xcrun", ["devicectl", "device", "install", "app", "--device", this.udid, app], {
				timeoutMs: 600_000,
			});
	}

	async launch(bundle: string): Promise<void> {
		if (this.simulator) {
			await checked(this.#run, "xcrun", ["simctl", "launch", "--terminate-running-process", this.udid, bundle], {
				timeoutMs: 60_000,
			});
		} else {
			await checked(
				this.#run,
				"xcrun",
				["devicectl", "device", "process", "launch", "--device", this.udid, "--terminate-existing", bundle],
				{ timeoutMs: 120_000 },
			);
		}
	}

	async openUrl(url: string, bundle?: string): Promise<void> {
		if (this.simulator) {
			await checked(this.#run, "xcrun", ["simctl", "openurl", this.udid, url], { timeoutMs: 30_000 });
			return;
		}
		if (!bundle) throw new Error("An iPhone opens a deep link in an app; name the app with app");
		await checked(
			this.#run,
			"xcrun",
			["devicectl", "device", "process", "launch", "--device", this.udid, "--payload-url", url, bundle],
			{ timeoutMs: 120_000 },
		);
	}

	/**
	 * A simulator app's log since a time, in seconds since the epoch, or its last minute, by its executable's name; with
	 * the time of its last line. An iPhone's log is not read; its app's output is its run's.
	 */
	async logs(executable: string, since?: number): Promise<{ lines: string[]; last?: number }> {
		if (!this.simulator) {
			throw new Error(
				"Castro reads no iPhone's log; an app started by its run prints to the run, which runs read reads",
			);
		}
		const start = since === undefined ? ["--last", "1m"] : ["--start", logTime(since)];
		const output = await checked(
			this.#run,
			"xcrun",
			[
				"simctl",
				"spawn",
				this.udid,
				"log",
				"show",
				"--style",
				"ndjson",
				"--predicate",
				`process == ${JSON.stringify(executable)}`,
				...start,
			],
			{ timeoutMs: 60_000 },
		);
		const lines: string[] = [];
		let last = since;
		for (const line of output.split("\n")) {
			if (!line.startsWith("{")) continue;
			const entry = JSON.parse(line) as {
				timestamp?: string;
				eventMessage?: string;
				messageType?: string;
				subsystem?: string;
			};
			const time = entry.timestamp
				? Date.parse(entry.timestamp.replace(" ", "T").replace(/([+-]\d\d)(\d\d)$/, "$1:$2")) / 1000
				: undefined;
			if (time !== undefined && since !== undefined && time <= since) continue;
			if (time !== undefined) last = time;
			const level = entry.messageType && entry.messageType !== "Default" ? `${entry.messageType} ` : "";
			lines.push(`${level}${entry.subsystem ? `[${entry.subsystem}] ` : ""}${entry.eventMessage ?? ""}`);
		}
		return { lines, ...(last === undefined ? {} : { last }) };
	}
}

/** A time as log show takes it, on the Mac's clock, which a simulator shares. */
function logTime(seconds: number): string {
	const date = new Date(seconds * 1000 + 1);
	const pad = (value: number, width = 2) => String(value).padStart(width, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

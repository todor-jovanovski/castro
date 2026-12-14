// The phone part of the agent's ui tool (docs/phase-4-plan.md's step 5): the same actions as on the browser, on an
// emulator, a simulator or a phone. look reads the screen into a tree of elements with references; act acts on one by
// its reference, finding it again on the screen as it is, and answers with what changed once the screen has settled;
// open starts an app or opens a deep link; logs reads the app's log since the agent last asked.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { snapshotChange } from "../browser/snapshot.ts";
import { readToolLockfile, toolFolderName } from "../editor/tools/lockfile.ts";
import { thisPackageDir } from "../setup/castro-package.ts";
import { installLayout } from "../setup/install-layout.ts";
import { AndroidDevice, androidDevices, androidKey, androidTools, startEmulator } from "./android.ts";
import { type Device, devicesText, findDevice } from "./devices.ts";
import { type Exec, exec } from "./exec.ts";
import { bootSimulator, IosDevice, iosKey, iPhones, simulators } from "./ios.ts";
import {
	type Bounds,
	centerOf,
	findByKey,
	References,
	type ScreenElement,
	type Snapshot,
	snapshotOf,
} from "./screen.ts";

export type PhoneGesture =
	| "click"
	| "double-click"
	| "long-press"
	| "type"
	| "press"
	| "scroll"
	| "back"
	| "check"
	| "uncheck";

export interface PhoneParams {
	action: "devices" | "open" | "look" | "act" | "screenshot" | "logs";
	device?: string;
	/** An app's package or bundle id. */
	app?: string;
	url?: string;
	ref?: string;
	do?: string;
	text?: string;
	submit?: boolean;
	direction?: "down" | "up" | "left" | "right" | "top" | "bottom";
	timeout?: number;
}

export type PhoneAnswer = { text: string } | { text: string; image: Buffer };

/** Android's own windows, which every screen has, left out of what look shows. */
const SYSTEM_APPS = ["com.android.systemui"];
/** How long an action waits for its element, by default. */
const ACTION_SECONDS = 10;
/** How long the screen has to settle after an action. */
const SETTLE_MS = 4000;
const DEVICES_MS = 5000;

interface DeviceState {
	references: References;
	last?: Snapshot;
	/** The app the agent opened there last. */
	app?: string;
	/** Where the agent's last read of each app's log ended. */
	logs: Map<string, number>;
}

type Driver =
	| { platform: "android"; device: Device; android: AndroidDevice }
	| { platform: "ios"; device: Device; ios: IosDevice };

export interface PhonesOptions {
	run?: Exec;
	/** AXe's program, installed if need be: Castro's own, by default. */
	axe?: () => Promise<string>;
}

export class Phones {
	readonly #run: Exec;
	readonly #axe: () => Promise<string>;
	readonly #states = new Map<string, DeviceState>();
	#listed?: { at: number; devices: Device[] };

	constructor(options: PhonesOptions = {}) {
		this.#run = options.run ?? exec;
		this.#axe = options.axe ?? (() => axeProgram());
	}

	/** Every emulator, simulator and phone, as a moment ago. */
	async devices(fresh = false): Promise<Device[]> {
		if (!fresh && this.#listed && Date.now() - this.#listed.at < DEVICES_MS) return this.#listed.devices;
		const tools = androidTools();
		const [android, sims, phones] = await Promise.all([
			tools ? androidDevices(this.#run, tools).catch(() => []) : [],
			simulators(this.#run).catch(() => []),
			iPhones(this.#run).catch(() => []),
		]);
		const devices = [...android, ...sims, ...phones];
		this.#listed = { at: Date.now(), devices };
		return devices;
	}

	async answer(params: PhoneParams, progress: (line: string) => void): Promise<PhoneAnswer> {
		if (params.action === "devices") return { text: await this.#devicesAction(params, progress) };
		const driver = await this.#driver(needs(params.device, `${params.action} on a phone needs device`));
		const state = this.#state(driver.device);
		switch (params.action) {
			case "open":
				return { text: await this.#open(driver, state, params) };
			case "look":
				return { text: await this.#look(driver, state, params) };
			case "act":
				return { text: await this.#act(driver, state, params) };
			case "screenshot": {
				const image = driver.platform === "android" ? await driver.android.screenshot() : await driver.ios.screenshot();
				return { text: `Screenshot of ${driver.device.name}.`, image };
			}
			case "logs":
				return { text: await this.#logs(driver, state, params) };
		}
	}

	async #devicesAction(params: PhoneParams, progress: (line: string) => void): Promise<string> {
		const devices = await this.devices(true);
		if (!params.device) {
			return `${devicesText(devices)}\nui devices with device starts an emulator or simulator that is off; the other actions take device.`;
		}
		const device = findDevice(devices, params.device);
		if (device.state === "running") return `${device.name} (${device.id}) runs already.`;
		if (device.state === "unavailable")
			throw new Error(`${device.name} cannot be used: ${device.detail ?? "it is not ready"}`);
		if (device.platform === "android") {
			const tools = needs(androidTools(), "adb is not installed; install Android's platform tools");
			const serial = await startEmulator(this.#run, tools, device.id, progress);
			this.#listed = undefined;
			return `The emulator ${device.name} runs, as ${serial}.`;
		}
		progress(`booting the simulator ${device.name}`);
		await bootSimulator(this.#run, device.id);
		this.#listed = undefined;
		return `The simulator ${device.name} (${device.id}) runs, without Simulator's window.`;
	}

	async #driver(wanted: string): Promise<Driver> {
		const device = findDevice(await this.devices(), wanted);
		if (device.state !== "running") {
			throw new Error(
				device.state === "off"
					? `${device.name} is off; ui devices with device ${device.id} starts it`
					: `${device.name} cannot be used: ${device.detail ?? "it is not ready"}`,
			);
		}
		if (device.platform === "android") {
			const tools = needs(androidTools(), "adb is not installed");
			return { platform: "android", device, android: new AndroidDevice(this.#run, tools.adb, device.id) };
		}
		return {
			platform: "ios",
			device,
			ios: new IosDevice(this.#run, await this.#axe(), device.id, device.kind === "simulator"),
		};
	}

	#state(device: Device): DeviceState {
		let state = this.#states.get(device.id);
		if (!state) {
			state = { references: new References(), logs: new Map() };
			this.#states.set(device.id, state);
		}
		return state;
	}

	async #read(driver: Driver, state: DeviceState): Promise<Snapshot> {
		const roots = driver.platform === "android" ? await this.#androidScreen(driver.android) : await driver.ios.screen();
		const snapshot = snapshotOf(roots, state.references, { dropApps: SYSTEM_APPS });
		state.last = snapshot;
		return snapshot;
	}

	/** Android's screen, woken first, since a dozing phone shows nothing to read or act on. */
	async #androidScreen(android: AndroidDevice): Promise<ScreenElement[]> {
		const power = await android.shell("dumpsys power | grep -E 'mWakefulness='").catch(() => "");
		if (power && !/Awake/.test(power)) {
			await android.keys([224]);
			await android.shell("wm dismiss-keyguard").catch(() => "");
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		return android.screen();
	}

	/** Reads the screen until two reads agree, as after an action, for a few seconds at most. */
	async #settled(driver: Driver, state: DeviceState): Promise<Snapshot> {
		const deadline = Date.now() + SETTLE_MS;
		await new Promise((resolve) => setTimeout(resolve, 300));
		let previous = await this.#read(driver, state);
		while (Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 300));
			const next = await this.#read(driver, state);
			if (next.text === previous.text) return next;
			previous = next;
		}
		return previous;
	}

	async #heading(driver: Driver, state: DeviceState): Promise<string> {
		const front = driver.platform === "android" ? await driver.android.foreground().catch(() => undefined) : undefined;
		const app = front ?? state.app;
		return `${driver.device.platform} ${driver.device.kind} "${driver.device.name}" (${driver.device.id})${app ? `, ${app} in front` : ""}`;
	}

	async #open(driver: Driver, state: DeviceState, params: PhoneParams): Promise<string> {
		if (!params.url && !params.app)
			throw new Error("open on a phone needs app, the app's package or bundle id, or url, a deep link");
		if (params.app) state.app = params.app;
		if (params.url) {
			if (driver.platform === "android") await driver.android.openUrl(params.url, params.app);
			else await driver.ios.openUrl(params.url, params.app);
		} else if (params.app) {
			if (driver.platform === "android") await driver.android.launch(params.app);
			else await driver.ios.launch(params.app);
		}
		const snapshot = await this.#settled(driver, state);
		return `${await this.#heading(driver, state)}\n${snapshot.text}`;
	}

	async #look(driver: Driver, state: DeviceState, params: PhoneParams): Promise<string> {
		let snapshot = await this.#read(driver, state);
		if (params.text) {
			const deadline = Date.now() + (params.timeout ?? ACTION_SECONDS) * 1000;
			while (!snapshot.text.includes(params.text)) {
				if (Date.now() > deadline) {
					throw new Error(`The screen did not show "${params.text}" within ${params.timeout ?? ACTION_SECONDS} s`);
				}
				await new Promise((resolve) => setTimeout(resolve, 500));
				snapshot = await this.#read(driver, state);
			}
		}
		if (params.ref) {
			const entry = snapshot.elements.get(params.ref);
			if (!entry) throw new Error(`No element on the screen has the reference ${params.ref} now; look again.`);
			const part = snapshotOf([entry.element], state.references);
			return `${await this.#heading(driver, state)}\nThe part of ${params.ref}:\n${part.text}`;
		}
		return `${await this.#heading(driver, state)}\n${snapshot.text}`;
	}

	/** The element a reference names, on the screen as it is now, waiting for it to show and be enabled. */
	async #element(driver: Driver, state: DeviceState, ref: string, seconds: number): Promise<ScreenElement> {
		const key = state.last?.elements.get(ref)?.key;
		if (!key) throw new Error(`No element has the reference ${ref}; references come from the last look or act.`);
		const deadline = Date.now() + seconds * 1000;
		for (;;) {
			const found = findByKey(await this.#read(driver, state), key);
			if (found?.enabled) return found;
			if (Date.now() > deadline) {
				throw new Error(
					found
						? `${ref} stayed disabled for ${seconds} s`
						: `${ref} is not on the screen now; look again for the current references.`,
				);
			}
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
	}

	async #act(driver: Driver, state: DeviceState, params: PhoneParams): Promise<string> {
		const gesture = needs(params.do, "act needs do, what to do, as click or type") as PhoneGesture;
		const seconds = params.timeout ?? ACTION_SECONDS;
		const before = state.last?.text;
		const element = params.ref ? await this.#element(driver, state, params.ref, seconds) : undefined;
		const done = await this.#perform(driver, gesture, element, params);
		const after = await this.#settled(driver, state);
		return `${done}\n${screenAfter(before, after.text)}`;
	}

	async #perform(
		driver: Driver,
		gesture: PhoneGesture,
		element: ScreenElement | undefined,
		params: PhoneParams,
	): Promise<string> {
		const ref = params.ref;
		const onElement = (what: string) => needs(element, `${what} needs the element's ref, from look`);
		const point = (bounds: Bounds) => centerOf(bounds);
		switch (gesture) {
			case "click": {
				const at = point(onElement("click").bounds);
				await (driver.platform === "android" ? driver.android.tap(at.x, at.y) : driver.ios.tap(at.x, at.y));
				return `Tapped ${ref}.`;
			}
			case "double-click": {
				const at = point(onElement("double-click").bounds);
				if (driver.platform === "android") {
					await driver.android.tap(at.x, at.y);
					await driver.android.tap(at.x, at.y);
				} else {
					await driver.ios.doubleTap(at.x, at.y);
				}
				return `Double-tapped ${ref}.`;
			}
			case "long-press": {
				const at = point(onElement("long-press").bounds);
				await (driver.platform === "android" ? driver.android.longPress(at.x, at.y) : driver.ios.longPress(at.x, at.y));
				return `Long-pressed ${ref}.`;
			}
			case "check":
			case "uncheck": {
				const target = onElement(gesture);
				const wanted = gesture === "check";
				if (target.checked === wanted) return `${ref} was ${wanted ? "checked" : "unchecked"} already.`;
				const at = point(target.bounds);
				await (driver.platform === "android" ? driver.android.tap(at.x, at.y) : driver.ios.tap(at.x, at.y));
				return `Tapped ${ref} to ${gesture} it.`;
			}
			case "type": {
				const field = onElement("type");
				const at = point(field.bounds);
				const typed = params.text ?? "";
				if (driver.platform === "android") {
					await driver.android.tap(at.x, at.y);
					// The caret to the end, then a delete for each character the field holds.
					const length = (field.value ?? "").length;
					if (length > 0) await driver.android.keys([123, ...Array(length + 1).fill(67)]);
					await driver.android.type(typed);
					if (params.submit) await driver.android.keys([66]);
				} else {
					await driver.ios.tap(at.x, at.y);
					if (field.value) await driver.ios.clearField();
					if (typed) await driver.ios.type(typed);
					if (params.submit) await driver.ios.key(40);
				}
				return `Typed ${JSON.stringify(typed)} into ${ref}${params.submit ? " and pressed Enter" : ""}.`;
			}
			case "press": {
				const keys = needs(params.text, "press needs the key in text, as Enter, Back or Home");
				if (element) {
					const at = point(element.bounds);
					await (driver.platform === "android" ? driver.android.tap(at.x, at.y) : driver.ios.tap(at.x, at.y));
				}
				for (const key of keys.split(/\s+|\+/).filter(Boolean)) {
					if (driver.platform === "android") await driver.android.keys([androidKey(key)]);
					else if (key.toLowerCase() === "home") await driver.ios.home();
					else await driver.ios.key(iosKey(key));
				}
				return `Pressed ${keys}${ref ? ` on ${ref}` : ""}.`;
			}
			case "back": {
				if (driver.platform === "android") {
					await driver.android.keys([4]);
				} else {
					// iOS has no back key: a swipe from the left edge goes back where the app allows it.
					const screen = await driver.ios.screen();
					const size = screen[0]?.bounds ?? { x: 0, y: 0, width: 390, height: 844 };
					await driver.ios.swipe({ x: 2, y: size.height / 2 }, { x: size.width * 0.7, y: size.height / 2 });
				}
				return "Went back.";
			}
			case "scroll": {
				const area = element?.bounds ?? (await this.#screenBounds(driver));
				const direction = params.direction ?? "down";
				const { from, to } = swipeFor(area, direction);
				if (driver.platform === "android") await driver.android.swipe(from, to);
				else await driver.ios.swipe(from, to);
				return `Scrolled ${ref ? `${ref} ` : ""}${direction}.`;
			}
			default:
				throw new Error(
					`A phone takes click, double-click, long-press, type, press, scroll, back, check and uncheck, not ${gesture}`,
				);
		}
	}

	async #screenBounds(driver: Driver): Promise<Bounds> {
		const roots = driver.platform === "android" ? await driver.android.screen() : await driver.ios.screen();
		const widest = roots.reduce<Bounds | undefined>(
			(best, root) => (!best || root.bounds.width * root.bounds.height > best.width * best.height ? root.bounds : best),
			undefined,
		);
		return widest ?? { x: 0, y: 0, width: 1080, height: 2000 };
	}

	async #logs(driver: Driver, state: DeviceState, params: PhoneParams): Promise<string> {
		const app =
			params.app ??
			state.app ??
			(driver.platform === "android" ? await driver.android.foreground().catch(() => undefined) : undefined);
		if (!app)
			throw new Error("logs on a phone needs app, the app's package or bundle id, or an app open ui open started");
		const since = state.logs.get(app);
		let read: { lines: string[]; last?: number };
		if (driver.platform === "android") {
			const pid = await driver.android.pidOf(app);
			if (!pid) throw new Error(`${app} does not run on ${driver.device.name}`);
			read = await driver.android.logs(pid, since);
		} else {
			read = await driver.ios.logs(await this.#executable(driver.ios, app), since);
		}
		if (read.last !== undefined) state.logs.set(app, read.last);
		if (read.lines.length === 0) return `Nothing in ${app}'s log since you last asked.`;
		return `${app}'s log${since === undefined ? ", its last lines" : " since you last asked"}:\n${read.lines.join("\n")}`;
	}

	/** A simulator app's executable, by which its log names its lines. */
	async #executable(ios: IosDevice, bundle: string): Promise<string> {
		if (!ios.simulator) return bundle;
		const info = await this.#run("xcrun", ["simctl", "appinfo", ios.udid, bundle], { timeoutMs: 20_000 });
		const executable = /CFBundleExecutable\s*=\s*"?([^";\n]+)"?;/.exec(info.stdout.toString("utf8"))?.[1]?.trim();
		if (!executable) throw new Error(`${bundle} is not installed on the simulator`);
		return executable;
	}
}

/** The screen after an action: what changed since the agent last saw it, or the whole of it when that reads better. */
function screenAfter(before: string | undefined, after: string): string {
	if (before === undefined) return `The screen now:\n${after}`;
	const change = snapshotChange(before, after);
	if (change === undefined) return "The screen did not change.";
	if (change === "most") return `The screen now:\n${after}`;
	const lines = ["The screen changed; + marks what is new or changed, with the elements around it:", change.text];
	if (change.gone.length > 0) {
		lines.push("Gone:", ...change.gone.slice(0, 20).map((line) => `  ${line.trim()}`));
		if (change.gone.length > 20) lines.push(`  and ${change.gone.length - 20} more`);
	}
	return lines.join("\n");
}

/** Where a scroll's swipe goes in an area: a swipe up shows what is further down. */
function swipeFor(area: Bounds, direction: NonNullable<PhoneParams["direction"]>) {
	const x = Math.round(area.x + area.width / 2);
	const y = Math.round(area.y + area.height / 2);
	const near = (start: number, size: number) => Math.round(start + size * 0.25);
	const far = (start: number, size: number) => Math.round(start + size * 0.75);
	switch (direction) {
		case "up":
		case "top":
			return { from: { x, y: near(area.y, area.height) }, to: { x, y: far(area.y, area.height) } };
		case "left":
			return { from: { x: near(area.x, area.width), y }, to: { x: far(area.x, area.width), y } };
		case "right":
			return { from: { x: far(area.x, area.width), y }, to: { x: near(area.x, area.width), y } };
		default:
			return { from: { x, y: far(area.y, area.height) }, to: { x, y: near(area.y, area.height) } };
	}
}

/** AXe, as Castro's tool lockfile pins it, installed the first time an iOS device is driven. */
export async function axeProgram(home: string = homedir()): Promise<string> {
	const tool = readToolLockfile(thisPackageDir()).tools.axe;
	const command = tool?.commands.axe;
	if (!tool || !command) throw new Error("Castro's tool lockfile has no axe");
	const toolsDir = installLayout(home).toolsDir;
	let folder = join(toolsDir, toolFolderName("axe", tool));
	if (!existsSync(folder)) {
		const { ensureTool } = await import("../editor/tools/install.ts");
		folder = await ensureTool({ toolsDir, node: process.execPath }, "axe", tool);
	}
	return join(folder, command.path);
}

function needs<T>(value: T | undefined, what: string): T {
	if (value === undefined || value === "") throw new Error(what);
	return value;
}

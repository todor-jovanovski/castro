// The phones the agent reaches (docs/phase-4-plan.md's step 5): Android's emulators and phones through adb, iOS's
// simulators through simctl and iPhones through devicectl, listed together, and named by an id or a name.

export type Platform = "android" | "ios";

export interface Device {
	/** What adb, simctl or devicectl names it by: a serial, a UDID, or an emulator's AVD while it is off. */
	id: string;
	name: string;
	platform: Platform;
	kind: "emulator" | "simulator" | "phone";
	/** Whether it runs, so apps can run on it. */
	state: "running" | "off" | "unavailable";
	/** Its model and system, or why it cannot be used. */
	detail?: string;
}

/** A device by its id or its name, either in any case; a name several share is ambiguous. */
export function findDevice(devices: readonly Device[], wanted: string): Device {
	const exact = devices.find((device) => device.id === wanted);
	if (exact) return exact;
	const lower = wanted.toLowerCase();
	const named = devices.filter((device) => device.id.toLowerCase() === lower || device.name.toLowerCase() === lower);
	const running = named.filter((device) => device.state === "running");
	if (running.length === 1) return running[0] as Device;
	if (named.length === 1) return named[0] as Device;
	if (named.length > 1) {
		throw new Error(
			`Several devices are named ${wanted}; name one by its id: ${named.map((device) => device.id).join(", ")}`,
		);
	}
	throw new Error(`No device is named ${wanted}; ui devices lists them`);
}

/** The lines ui devices answers with. */
export function devicesText(devices: readonly Device[]): string {
	if (devices.length === 0) {
		return "No device: neither adb nor Xcode finds an emulator, a simulator or a phone. Android needs its SDK, iOS needs Xcode.";
	}
	const order = { running: 0, off: 1, unavailable: 2 };
	const sorted = [...devices].sort(
		(a, b) => order[a.state] - order[b.state] || a.platform.localeCompare(b.platform) || a.name.localeCompare(b.name),
	);
	const lines = sorted.map((device) => {
		const detail = device.detail ? `, ${device.detail}` : "";
		return `${device.platform} ${device.kind} "${device.name}" (${device.id}): ${device.state}${detail}`;
	});
	return lines.join("\n");
}

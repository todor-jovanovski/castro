import { describe, expect, it } from "vitest";
import { keyId } from "./keys.ts";
import { macosTakenKeys, parseHotkeyChanges } from "./macos.ts";

const taken = (changes: Parameters<typeof macosTakenKeys>[0]) =>
	macosTakenKeys(changes).map((taken) => `${keyId(taken.key)}: ${taken.by}`);

describe("macosTakenKeys", () => {
	it("takes the keys macOS takes by default, and no shortcut it leaves off", () => {
		const keys = taken(new Map());
		expect(keys).toContain("cmd+tab: macOS (the app switcher)");
		expect(keys).toContain("cmd+space: macOS (Show Spotlight search)");
		expect(keys).toContain("ctrl+left: macOS (Move left a space)");
		expect(keys).not.toContain("ctrl+1: macOS (Switch to Desktop 1)");
	});

	it("takes your changes in System Settings over the defaults", () => {
		const changes = parseHotkeyChanges({
			AppleSymbolicHotKeys: {
				// Spotlight turned off, as for another launcher.
				"64": { enabled: false, value: { parameters: [32, 49, 1048576], type: "standard" } },
				// Switching to Desktop 1 turned on, at ctrl+1.
				"118": { enabled: true, value: { parameters: [65535, 18, 262144], type: "standard" } },
				// Mission Control moved to cmd+ctrl+up: the arrow keys carry the function key's flag too.
				"32": { enabled: true, value: { parameters: [65535, 126, 8650752 | 1048576], type: "standard" } },
				// On, with no key given: the default's.
				"79": { enabled: true },
				// A key the keymap cannot name.
				"36": { enabled: true, value: { parameters: [65535, 160, 0], type: "standard" } },
				// One macOS gives no name here, which still takes its key.
				"999": { enabled: true, value: { parameters: [97, 0, 1572864], type: "standard" } },
				"164": { enabled: false, value: { parameters: [65535, 65535, 0], type: "modifier" } },
			},
		});
		const keys = taken(changes);
		expect(keys.filter((line) => line.includes("Spotlight"))).toEqual([]);
		expect(keys).toContain("ctrl+1: macOS (Switch to Desktop 1)");
		expect(keys).toContain("cmd+ctrl+up: macOS (Mission Control)");
		expect(keys).toContain("ctrl+left: macOS (Move left a space)");
		expect(keys.filter((line) => line.includes("Show Desktop"))).toEqual([]);
		expect(keys).toContain("cmd+alt+a: macOS (a keyboard shortcut in System Settings)");
	});

	it("reads nothing from a plist without shortcuts", () => {
		expect(parseHotkeyChanges({})).toEqual(new Map());
		expect(parseHotkeyChanges(undefined)).toEqual(new Map());
	});
});

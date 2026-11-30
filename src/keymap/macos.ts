// The keys macOS takes before any app: the app switcher and the like, which no setting changes, and the keyboard
// shortcuts in System Settings, which macOS keeps in com.apple.symbolichotkeys only once you change one of them, so
// each starts from its default here and takes what you set over it.
import { spawnSync } from "node:child_process";
import { type Key, parseKey } from "./keys.ts";
import type { TakenKey } from "./resolve.ts";

interface SystemShortcut {
	key: string;
	description: string;
	/** Whether macOS turns it on until you change it. */
	enabled: boolean;
}

/** The shortcuts no setting changes. */
const FIXED: readonly SystemShortcut[] = [
	{ key: "cmd+tab", description: "the app switcher", enabled: true },
	{ key: "cmd+shift+tab", description: "the app switcher", enabled: true },
	{ key: "cmd+alt+esc", description: "Force Quit Applications", enabled: true },
	{ key: "cmd+ctrl+q", description: "Lock Screen", enabled: true },
	{ key: "cmd+shift+q", description: "Log Out", enabled: true },
];

/** System Settings' keyboard shortcuts, by their id in com.apple.symbolichotkeys, with macOS's default for each. */
const SYMBOLIC_HOTKEYS: Readonly<Record<number, SystemShortcut>> = {
	7: { key: "ctrl+f2", description: "Move focus to the menu bar", enabled: true },
	8: { key: "ctrl+f3", description: "Move focus to the Dock", enabled: true },
	9: { key: "ctrl+f4", description: "Move focus to active or next window", enabled: true },
	10: { key: "ctrl+f5", description: "Move focus to window toolbar", enabled: true },
	11: { key: "ctrl+f6", description: "Move focus to floating window", enabled: true },
	12: { key: "ctrl+f1", description: "Turn keyboard access on or off", enabled: true },
	13: { key: "ctrl+f7", description: "Change the way Tab moves focus", enabled: true },
	15: { key: "cmd+alt+8", description: "Turn zoom on or off", enabled: false },
	17: { key: "cmd+alt+=", description: "Zoom in", enabled: false },
	19: { key: "cmd+alt+-", description: "Zoom out", enabled: false },
	21: { key: "cmd+ctrl+alt+8", description: "Invert colors", enabled: false },
	23: { key: "cmd+alt+\\", description: "Turn image smoothing on or off", enabled: false },
	25: { key: "cmd+ctrl+alt+.", description: "Increase contrast", enabled: false },
	26: { key: "cmd+ctrl+alt+,", description: "Decrease contrast", enabled: false },
	27: { key: "cmd+`", description: "Move focus to next window", enabled: true },
	28: { key: "cmd+shift+3", description: "Save picture of screen as a file", enabled: true },
	29: { key: "cmd+ctrl+shift+3", description: "Copy picture of screen to the clipboard", enabled: true },
	30: { key: "cmd+shift+4", description: "Save picture of selected area as a file", enabled: true },
	31: { key: "cmd+ctrl+shift+4", description: "Copy picture of selected area to the clipboard", enabled: true },
	32: { key: "ctrl+up", description: "Mission Control", enabled: true },
	33: { key: "ctrl+down", description: "Application windows", enabled: true },
	36: { key: "f11", description: "Show Desktop", enabled: true },
	52: { key: "cmd+alt+d", description: "Turn Dock hiding on or off", enabled: true },
	57: { key: "ctrl+f8", description: "Move focus to status menus", enabled: true },
	59: { key: "cmd+f5", description: "Turn VoiceOver on or off", enabled: true },
	60: { key: "ctrl+space", description: "Select the previous input source", enabled: true },
	61: { key: "ctrl+alt+space", description: "Select next source in Input menu", enabled: true },
	64: { key: "cmd+space", description: "Show Spotlight search", enabled: true },
	65: { key: "cmd+alt+space", description: "Show Finder search window", enabled: true },
	79: { key: "ctrl+left", description: "Move left a space", enabled: true },
	81: { key: "ctrl+right", description: "Move right a space", enabled: true },
	98: { key: "cmd+shift+/", description: "Show Help menu", enabled: true },
	...Object.fromEntries(
		Array.from({ length: 9 }, (_, index) => [
			118 + index,
			{ key: `ctrl+${index + 1}`, description: `Switch to Desktop ${index + 1}`, enabled: false },
		]),
	),
	162: { key: "cmd+alt+f5", description: "Show Accessibility controls", enabled: true },
	184: { key: "cmd+shift+5", description: "Screenshot and recording options", enabled: true },
};

/**
 * A change you made to a shortcut in System Settings: whether it is on, and its key, which is null for one the keymap
 * cannot name, and undefined when macOS kept the default's.
 */
export interface HotkeyChange {
	enabled: boolean;
	key?: Key | null;
}

/** The keys macOS takes before any app, with your changes to its shortcuts over its defaults. */
export function macosTakenKeys(changes: ReadonlyMap<number, HotkeyChange> = readHotkeyChanges()): TakenKey[] {
	const taken: TakenKey[] = FIXED.map((shortcut) => ({
		key: parsed(shortcut.key),
		by: `macOS (${shortcut.description})`,
	}));
	const ids = new Set([...Object.keys(SYMBOLIC_HOTKEYS).map(Number), ...changes.keys()]);
	for (const id of ids) {
		const shortcut = SYMBOLIC_HOTKEYS[id];
		const change = changes.get(id);
		const enabled = change?.enabled ?? shortcut?.enabled ?? false;
		const key = change?.key === undefined ? shortcut && parsed(shortcut.key) : change.key;
		if (!enabled || !key) continue;
		taken.push({
			key,
			by: `macOS (${shortcut?.description ?? "a keyboard shortcut in System Settings"})`,
			fix: "turn it off in System Settings, Keyboard, Keyboard Shortcuts",
		});
	}
	return taken;
}

function parsed(text: string): Key {
	const result = parseKey(text);
	if ("error" in result) throw new Error(`macOS's shortcut ${text} is not a key: ${result.error}`);
	return result.key;
}

/** Your changes to System Settings' keyboard shortcuts; none where macOS cannot say. */
function readHotkeyChanges(): Map<number, HotkeyChange> {
	const exported = spawnSync("/usr/bin/defaults", ["export", "com.apple.symbolichotkeys", "-"], { timeout: 5000 });
	if (exported.status !== 0) return new Map();
	const json = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
		input: exported.stdout,
		encoding: "utf8",
		timeout: 5000,
	});
	if (json.status !== 0) return new Map();
	try {
		return parseHotkeyChanges(JSON.parse(json.stdout));
	} catch {
		return new Map();
	}
}

const SHIFT = 0x20000;
const CTRL = 0x40000;
const ALT = 0x80000;
const CMD = 0x100000;

/** macOS's virtual key codes of a US keyboard, which name a key wherever it is on yours. */
const KEY_CODES: Readonly<Record<number, string>> = {
	0: "a",
	1: "s",
	2: "d",
	3: "f",
	4: "h",
	5: "g",
	6: "z",
	7: "x",
	8: "c",
	9: "v",
	11: "b",
	12: "q",
	13: "w",
	14: "e",
	15: "r",
	16: "y",
	17: "t",
	18: "1",
	19: "2",
	20: "3",
	21: "4",
	22: "6",
	23: "5",
	24: "=",
	25: "9",
	26: "7",
	27: "-",
	28: "8",
	29: "0",
	30: "]",
	31: "o",
	32: "u",
	33: "[",
	34: "i",
	35: "p",
	36: "enter",
	37: "l",
	38: "j",
	39: "'",
	40: "k",
	41: ";",
	42: "\\",
	43: ",",
	44: "/",
	45: "n",
	46: "m",
	47: ".",
	48: "tab",
	49: "space",
	50: "`",
	51: "backspace",
	53: "esc",
	96: "f5",
	97: "f6",
	98: "f7",
	99: "f3",
	100: "f8",
	101: "f9",
	103: "f11",
	109: "f10",
	111: "f12",
	115: "home",
	116: "pageup",
	117: "delete",
	118: "f4",
	119: "end",
	120: "f2",
	121: "pagedown",
	122: "f1",
	123: "left",
	124: "right",
	125: "down",
	126: "up",
};

/** Your changes to System Settings' keyboard shortcuts, from com.apple.symbolichotkeys as JSON. */
export function parseHotkeyChanges(plist: unknown): Map<number, HotkeyChange> {
	const changes = new Map<number, HotkeyChange>();
	const hotkeys = (plist as { AppleSymbolicHotKeys?: Record<string, unknown> } | undefined)?.AppleSymbolicHotKeys;
	if (typeof hotkeys !== "object" || hotkeys === null) return changes;
	for (const [id, value] of Object.entries(hotkeys)) {
		const entry = value as { enabled?: unknown; value?: { parameters?: unknown; type?: unknown } };
		if (!/^\d+$/.test(id) || typeof entry?.enabled !== "boolean") continue;
		const parameters = entry.value?.parameters;
		let key: Key | null | undefined;
		if (Array.isArray(parameters)) {
			const [, code, flags] = parameters as unknown[];
			const base = typeof code === "number" ? KEY_CODES[code] : undefined;
			key =
				base && typeof flags === "number" && entry.value?.type === "standard"
					? { cmd: !!(flags & CMD), ctrl: !!(flags & CTRL), alt: !!(flags & ALT), shift: !!(flags & SHIFT), base }
					: null;
		}
		changes.set(Number(id), { enabled: entry.enabled, key });
	}
	return changes;
}

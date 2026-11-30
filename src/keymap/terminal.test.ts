import { describe, expect, it } from "vitest";
import { type Key, parseKey } from "./keys.ts";
import { currentTerminal, keysNeeding, needsKittyProtocol } from "./terminal.ts";

function key(text: string): Key {
	const parsed = parseKey(text);
	if ("error" in parsed) throw new Error(parsed.error);
	return parsed.key;
}

describe("needsKittyProtocol", () => {
	it("passes the keys a terminal sends as themselves without it", () => {
		for (const text of [
			"ctrl+alt+b",
			"ctrl+alt+j",
			"ctrl+alt+]",
			"ctrl+\\",
			"ctrl+space",
			"alt+enter",
			"alt+shift+tab",
			"alt+shift+/",
			"alt+7",
			"ctrl+alt+left",
			"ctrl+shift+pageup",
			"shift+f5",
		]) {
			expect(needsKittyProtocol(key(text)), text).toBe(false);
		}
	});

	it("needs it for the keys a terminal sends as another key, or not at all, without it", () => {
		for (const text of [
			"cmd+b",
			"ctrl+alt+shift+o",
			"ctrl+alt+7",
			"ctrl+alt+/",
			"ctrl+alt+[",
			"ctrl+alt+i",
			"ctrl+alt+m",
			"ctrl+alt+esc",
			"ctrl+tab",
			"ctrl+enter",
			"ctrl+backspace",
			"alt+shift+enter",
			"alt+shift+space",
		]) {
			expect(needsKittyProtocol(key(text)), text).toBe(true);
		}
	});
});

describe("keysNeeding", () => {
	it("names the keys that need Option to act as Alt, and those that need the Kitty keyboard protocol", () => {
		expect(keysNeeding(["ctrl+alt+b", "ctrl+alt+7", "ctrl+tab", "ctrl+g"].map(key))).toEqual({
			optionAsAlt: ["ctrl+alt+b", "ctrl+alt+7"],
			kittyProtocol: ["ctrl+alt+7", "ctrl+tab"],
		});
	});
});

describe("currentTerminal", () => {
	it("tells WezTerm from the terminals Castro cannot configure yet, through herdr too", () => {
		expect(currentTerminal({ TERM_PROGRAM: "herdr", WEZTERM_PANE: "0" })).toEqual({ kind: "wezterm" });
		expect(currentTerminal({ TERM_PROGRAM: "herdr", GHOSTTY_RESOURCES_DIR: "/x" })).toEqual({
			kind: "other",
			name: "Ghostty",
		});
		expect(currentTerminal({ TERM_PROGRAM: "herdr" })).toEqual({ kind: "unknown" });
	});
});

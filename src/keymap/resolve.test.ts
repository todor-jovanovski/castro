import { describe, expect, it } from "vitest";
import { parseKeymapFile } from "./keymap-file.ts";
import { type Key, keyId, parseKey } from "./keys.ts";
import { macosTakenKeys } from "./macos.ts";
import { type Keymap, type KeymapAction, type Layers, NO_LAYERS, resolveKeymap } from "./resolve.ts";
import { SECTIONS, STARTER_KEYMAP } from "./starter.ts";
import { WEZTERM_LOST_KEYS, WEZTERM_MAC_CONVENTIONS } from "./wezterm.ts";

function key(text: string): Key {
	const parsed = parseKey(text);
	if ("error" in parsed) throw new Error(parsed.error);
	return parsed.key;
}

function resolve(file: string, layers: Partial<Layers> = {}): Keymap {
	return resolveKeymap(parseKeymapFile(file, "keymap.toml"), { ...NO_LAYERS, ...layers });
}

function action(keymap: Keymap, section: string, name: string): KeymapAction {
	const found = keymap.actions.find((candidate) => candidate.section === section && candidate.name === name);
	if (!found) throw new Error(`no ${section} ${name}`);
	return found;
}

const keysOf = (found: KeymapAction) =>
	found.keys.map((bound) => `${keyId(bound.key)}${bound.yours ? " (yours)" : ""}`);
const leftOutOf = (found: KeymapAction) => found.leftOut.map((left) => keyId(left.key));

describe("the starter keymap", () => {
	it("names each action once, with keys the keymap can write, globals bindable in herdr", () => {
		const names = SECTIONS.flatMap((section) => STARTER_KEYMAP[section].map((action) => action.name));
		expect(new Set(names).size).toBe(names.length);
		for (const section of SECTIONS) {
			for (const { name, keys } of STARTER_KEYMAP[section]) {
				for (const text of keys) expect(parseKey(text), `${section} ${name}`).toHaveProperty("key");
			}
		}
		expect(() => resolve("")).not.toThrow();
	});

	it("clashes with nothing macOS, WezTerm's Mac conventions and lost keys, herdr's prefix or pi take by default", () => {
		const keymap = resolve("", {
			macos: macosTakenKeys(new Map()),
			terminal: [...WEZTERM_MAC_CONVENTIONS, ...WEZTERM_LOST_KEYS],
			herdr: [{ key: key("ctrl+b"), by: "herdr's prefix" }],
		});
		expect(keymap.refusals).toEqual([]);
		expect(keymap.actions.flatMap((found) => found.leftOut)).toEqual([]);
		expect(keysOf(action(keymap, "global", "go-to-file"))).toEqual(["ctrl+alt+shift+o"]);
		expect(keysOf(action(keymap, "editor", "back"))).toEqual(["ctrl+alt+left"]);
	});
});

describe("resolveKeymap", () => {
	it("takes your keys for an action instead of its starter keys, or none", () => {
		const keymap = resolve(`
[global]
go-to-file = ["ctrl+alt+n", "ctrl+alt+shift+o"]
[editor]
file-structure = []
`);
		expect(keysOf(action(keymap, "global", "go-to-file"))).toEqual(["ctrl+alt+n (yours)", "ctrl+alt+shift+o (yours)"]);
		expect(action(keymap, "global", "go-to-file").yours).toBe(true);
		expect(keysOf(action(keymap, "editor", "file-structure"))).toEqual([]);
		expect(keysOf(action(keymap, "editor", "go-to-declaration"))).toEqual(["ctrl+alt+b"]);
		expect(keymap.refusals).toEqual([]);
	});

	it("leaves out a starter key one of yours takes, in any section it clashes with", () => {
		const keymap = resolve(`
[editor]
go-to-type = "ctrl+alt+b"
[global]
search-everywhere = "ctrl+alt+e"
`);
		expect(keysOf(action(keymap, "editor", "go-to-type"))).toEqual(["ctrl+alt+b (yours)"]);
		expect(keysOf(action(keymap, "editor", "go-to-declaration"))).toEqual([]);
		expect(action(keymap, "editor", "go-to-declaration").leftOut).toEqual([
			{
				key: key("ctrl+alt+b"),
				takenBy: [{ layer: "keymap", section: "editor", action: "go-to-type", yours: true }],
			},
		]);
		expect(leftOutOf(action(keymap, "editor", "recent-files"))).toEqual(["ctrl+alt+e"]);
		expect(keymap.refusals).toEqual([]);
	});

	it("refuses two keys of yours that clash, naming each for the other", () => {
		const keymap = resolve(`
[global]
go-to-file = "ctrl+alt+k"
[agent]
"app.model.select" = "ctrl+alt+k"
`);
		expect(keymap.refusals).toEqual([
			{
				section: "global",
				action: "go-to-file",
				key: key("ctrl+alt+k"),
				takenBy: [{ layer: "keymap", section: "agent", action: "app.model.select", yours: true }],
			},
			{
				section: "agent",
				action: "app.model.select",
				key: key("ctrl+alt+k"),
				takenBy: [{ layer: "keymap", section: "global", action: "go-to-file", yours: true }],
			},
		]);
	});

	it("lets editor and agent keys share a key, since they reach different panes", () => {
		const keymap = resolve(`
[editor]
go-to-type = "ctrl+alt+k"
[agent]
"app.model.select" = "ctrl+alt+k"
`);
		expect(keymap.refusals).toEqual([]);
		expect(keysOf(action(keymap, "agent", "app.model.select"))).toEqual(["ctrl+alt+k (yours)"]);
	});

	it("refuses a key of yours that macOS, the terminal or herdr takes, and leaves out a starter key they take", () => {
		const keymap = resolve('[editor]\ngo-to-type = "ctrl+alt+space"\n', {
			macos: macosTakenKeys(new Map()),
			terminal: [{ key: key("ctrl+alt+e"), by: "your WezTerm configuration" }],
			herdr: [{ key: key("ctrl+alt+shift+o"), by: "your herdr configuration" }],
		});
		expect(keymap.refusals).toEqual([
			{
				section: "editor",
				action: "go-to-type",
				key: key("ctrl+alt+space"),
				takenBy: [
					{
						layer: "macos",
						by: "macOS (Select next source in Input menu)",
						fix: "turn it off in System Settings, Keyboard, Keyboard Shortcuts",
					},
				],
			},
		]);
		expect(action(keymap, "editor", "recent-files").leftOut).toEqual([
			{ key: key("ctrl+alt+e"), takenBy: [{ layer: "terminal", by: "your WezTerm configuration" }] },
		]);
		expect(leftOutOf(action(keymap, "global", "go-to-file"))).toEqual(["ctrl+alt+shift+o"]);
	});

	it("checks editor and global keys against Neovim's, unless an entry takes them from Vim on purpose", () => {
		const neovim = [{ key: key("ctrl+q"), by: "Neovim (normal mode: blockwise Visual mode)" }];
		const refused = resolve('[editor]\ngo-to-line = "ctrl+q"\n[global]\ngo-to-file = "ctrl+q"\n', { neovim });
		expect(refused.refusals.map((refusal) => [refusal.section, refusal.takenBy])).toEqual([
			[
				"global",
				[
					{ layer: "neovim", by: "Neovim (normal mode: blockwise Visual mode)" },
					{ layer: "keymap", section: "editor", action: "go-to-line", yours: true },
				],
			],
			[
				"editor",
				[
					{ layer: "neovim", by: "Neovim (normal mode: blockwise Visual mode)" },
					{ layer: "keymap", section: "global", action: "go-to-file", yours: true },
				],
			],
		]);
		const taken = resolve('[editor]\ngo-to-line = { keys = "ctrl+q", over-vim = true }\n', { neovim });
		expect(taken.refusals).toEqual([]);
		expect(action(taken, "editor", "go-to-line").overVim).toBe(true);
		expect(keysOf(action(taken, "editor", "go-to-line"))).toEqual(["ctrl+q (yours)"]);
	});

	it("checks global keys against pi's own, which an agent entry of yours frees", () => {
		const refused = resolve('[global]\ngo-to-file = "ctrl+p"\n');
		expect(refused.refusals[0]?.takenBy).toEqual([
			{ layer: "pi", action: "app.model.cycleForward" },
			{ layer: "pi", action: "app.session.togglePath" },
			{ layer: "pi", action: "app.models.toggleProvider" },
		]);
		const freed = resolve(`
[global]
go-to-file = "ctrl+p"
[agent]
"app.model.cycleForward" = "alt+n"
"app.session.togglePath" = []
"app.models.toggleProvider" = []
`);
		expect(freed.refusals).toEqual([]);
		expect(keysOf(action(freed, "agent", "app.model.cycleForward"))).toEqual(["alt+n (yours)"]);
	});

	it("checks Castro's own agent keys against pi's own, but not against the editor's", () => {
		const refused = resolve('[agent]\ntoggle-unfocused = "ctrl+p"\n');
		expect(refused.refusals[0]).toMatchObject({ section: "agent", action: "toggle-unfocused" });
		expect(refused.refusals[0]?.takenBy).toContainEqual({ layer: "pi", action: "app.model.cycleForward" });
		const shared = resolve('[agent]\ntoggle-unfocused = "ctrl+alt+k"\n');
		expect(shared.refusals).toEqual([]);
		expect(keysOf(action(shared, "editor", "send-to-agent"))).toEqual(["ctrl+alt+k"]);
		expect(keysOf(action(shared, "agent", "toggle-unfocused"))).toEqual(["ctrl+alt+k (yours)"]);
	});

	it("lists pi's own keys for pi's actions your keymap file leaves alone", () => {
		const keymap = resolve("");
		const select = action(keymap, "agent", "app.model.select");
		expect(select).toMatchObject({ pi: true, yours: false });
		expect(keysOf(select)).toEqual(["ctrl+l"]);
	});
});

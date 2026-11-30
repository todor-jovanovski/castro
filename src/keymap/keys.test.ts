import { describe, expect, it } from "vitest";
import {
	fromHerdrKey,
	fromNeovimKey,
	fromPiKey,
	fromWeztermKey,
	herdrKey,
	type Key,
	keyId,
	neovimKeys,
	parseKey,
	piKey,
	weztermKeys,
} from "./keys.ts";

function key(text: string): Key {
	const parsed = parseKey(text);
	if ("error" in parsed) throw new Error(parsed.error);
	return parsed.key;
}

function error(text: string): string {
	const parsed = parseKey(text);
	if ("key" in parsed) throw new Error(`${text} parsed as ${keyId(parsed.key)}`);
	return parsed.error;
}

describe("parseKey", () => {
	it("reads keys written one way, in any order and case, as one canonical key", () => {
		expect(keyId(key("cmd+shift+o"))).toBe("cmd+shift+o");
		expect(keyId(key("Shift+Cmd+O"))).toBe("cmd+shift+o");
		expect(keyId(key("option+enter"))).toBe("alt+enter");
		expect(keyId(key("ctrl+alt+cmd+shift+["))).toBe("cmd+ctrl+alt+shift+[");
		expect(keyId(key("cmd+/"))).toBe("cmd+/");
		expect(keyId(key("cmd+\\"))).toBe("cmd+\\");
		expect(keyId(key("f5"))).toBe("f5");
		expect(keyId(key("shift+f12"))).toBe("shift+f12");
		expect(keyId(key("ctrl+tab"))).toBe("ctrl+tab");
	});

	it("names the closest key for the names other tools use, shifted symbols and typos", () => {
		expect(error("command+o")).toMatch(/did you mean cmd\+o\?/);
		expect(error("super+escape")).toMatch(/did you mean cmd\+esc\?/);
		expect(error("cmd+?")).toMatch(/did you mean cmd\+shift\+\/\?/);
		expect(error("cmd++")).toMatch(/did you mean cmd\+shift\+=\?/);
		expect(error("ctrl+retrun")).toMatch(/did you mean ctrl\+enter\?/);
		expect(error("comand+b")).toMatch(/did you mean cmd\+b\?/);
		expect(error("cmd+f13")).not.toMatch(/did you mean/);
	});

	it("refuses keys that are not one shortcut", () => {
		expect(error("")).toMatch(/empty/);
		expect(error("cmd+shift")).toMatch(/only modifiers/);
		expect(error("cmd+a+b")).toMatch(/two keys/);
		expect(error("cmd+cmd+a")).toMatch(/cmd twice/);
		expect(error("shift+a")).toMatch(/no cmd, ctrl or alt/);
		expect(error("tab")).toMatch(/no cmd, ctrl or alt/);
	});
});

describe("each tool's notation", () => {
	it("writes keys as herdr reads them, and none herdr cannot bind", () => {
		expect(herdrKey(key("cmd+shift+esc"))).toBe("cmd+shift+esc");
		expect(herdrKey(key("option+ctrl+shift+esc"))).toBe("ctrl+alt+shift+esc");
		expect(herdrKey(key("alt+enter"))).toBe("alt+enter");
		expect(herdrKey(key("cmd+["))).toBe("cmd+[");
		expect(herdrKey(key("cmd+home"))).toBeUndefined();
		expect(herdrKey(key("cmd+pageup"))).toBeUndefined();
	});

	it("names every assignment of WezTerm's for a key, as its defaults hold them", () => {
		expect(weztermKeys(key("cmd+t"))).toEqual([{ key: "t", mods: "SUPER" }]);
		expect(weztermKeys(key("cmd+shift+f"))).toEqual([{ key: "F", mods: "SUPER" }]);
		expect(weztermKeys(key("cmd+esc"))).toEqual([{ key: "Escape", mods: "SUPER" }]);
		expect(weztermKeys(key("ctrl+alt+shift+o"))).toEqual([{ key: "O", mods: "ALT|CTRL" }]);
		expect(weztermKeys(key("ctrl+tab"))).toEqual([{ key: "Tab", mods: "CTRL" }]);
		expect(weztermKeys(key("alt+enter"))).toEqual([{ key: "Enter", mods: "ALT" }]);
		expect(weztermKeys(key("cmd+shift+["))).toEqual([
			{ key: "[", mods: "SHIFT|SUPER" },
			{ key: "{", mods: "SUPER" },
			{ key: "{", mods: "SHIFT|SUPER" },
		]);
	});

	it("writes keys as Neovim's keytrans() does, by both names where shift changes a symbol", () => {
		expect(neovimKeys(key("cmd+b"))).toEqual(["<D-b>"]);
		expect(neovimKeys(key("cmd+shift+f"))).toEqual(["<D-F>"]);
		expect(neovimKeys(key("cmd+alt+b"))).toEqual(["<M-D-b>"]);
		expect(neovimKeys(key("ctrl+f"))).toEqual(["<C-F>"]);
		expect(neovimKeys(key("ctrl+shift+f"))).toEqual(["<C-S-F>"]);
		expect(neovimKeys(key("cmd+ctrl+x"))).toEqual(["<C-D-X>"]);
		expect(neovimKeys(key("alt+shift+a"))).toEqual(["<M-A>"]);
		expect(neovimKeys(key("cmd+ctrl+alt+shift+x"))).toEqual(["<M-C-S-D-X>"]);
		expect(neovimKeys(key("ctrl+alt+b"))).toEqual(["<M-C-B>"]);
		expect(neovimKeys(key("ctrl+alt+shift+o"))).toEqual(["<M-C-S-O>"]);
		expect(neovimKeys(key("ctrl+alt+7"))).toEqual(["<M-C-7>"]);
		expect(neovimKeys(key("ctrl+alt+shift+7"))).toEqual(["<M-C-S-7>", "<M-C-&>"]);
		expect(neovimKeys(key("ctrl+alt+["))).toEqual(["<M-C-[>"]);
		expect(neovimKeys(key("cmd+shift+/"))).toEqual(["<S-D-/>", "<D-?>"]);
		expect(neovimKeys(key("cmd+shift+7"))).toEqual(["<S-D-7>", "<D-&>"]);
		expect(neovimKeys(key("cmd+shift+,"))).toEqual(["<S-D-,>", "<D-lt>"]);
		expect(neovimKeys(key("cmd+\\"))).toEqual(["<D-Bslash>"]);
		expect(neovimKeys(key("cmd+shift+\\"))).toEqual(["<S-D-Bslash>", "<D-Bar>"]);
		expect(neovimKeys(key("cmd+shift+esc"))).toEqual(["<S-D-Esc>"]);
		expect(neovimKeys(key("alt+enter"))).toEqual(["<M-CR>"]);
		expect(neovimKeys(key("ctrl+tab"))).toEqual(["<C-Tab>"]);
		expect(neovimKeys(key("f5"))).toEqual(["<F5>"]);
		expect(neovimKeys(key("cmd+shift+f5"))).toEqual(["<S-D-F5>"]);
	});

	it("writes keys as pi reads them", () => {
		expect(piKey(key("cmd+shift+o"))).toBe("shift+super+o");
		expect(piKey(key("ctrl+alt+esc"))).toBe("ctrl+alt+escape");
		expect(piKey(key("ctrl+alt+shift+o"))).toBe("ctrl+shift+alt+o");
		expect(piKey(key("cmd+pageup"))).toBe("super+pageUp");
	});
});

describe("reading what each tool takes", () => {
	const modifierSets = [
		"",
		"cmd+",
		"ctrl+",
		"alt+",
		"cmd+shift+",
		"ctrl+shift+",
		"ctrl+alt+",
		"ctrl+alt+shift+",
		"cmd+ctrl+alt+shift+",
	];
	const bases = [
		..."abz09`-=[]\\;',./",
		"esc",
		"enter",
		"tab",
		"space",
		"backspace",
		"delete",
		"up",
		"home",
		"pagedown",
	];
	const keys = modifierSets.flatMap((modifiers) =>
		[...bases, "f1", "f12"].flatMap((base) => {
			const parsed = parseKey(`${modifiers}${base}`);
			return "key" in parsed ? [parsed.key] : [];
		}),
	);

	it("reads back every key each tool's notation writes", () => {
		expect(keys.length).toBeGreaterThan(100);
		for (const written of keys) {
			const id = keyId(written);
			const herdr = herdrKey(written);
			if (herdr) expect(fromHerdrKey(herdr).map(keyId), herdr).toEqual([id]);
			for (const wezterm of weztermKeys(written)) {
				expect(fromWeztermKey(wezterm) && keyId(fromWeztermKey(wezterm) as Key), JSON.stringify(wezterm)).toBe(id);
			}
			for (const neovim of neovimKeys(written)) {
				expect(fromNeovimKey(neovim) && keyId(fromNeovimKey(neovim) as Key), neovim).toBe(id);
			}
			expect(fromPiKey(piKey(written)) && keyId(fromPiKey(piKey(written)) as Key), piKey(written)).toBe(id);
		}
	});

	it("reads herdr's names, ranges and uppercase letters, and nothing behind its prefix", () => {
		expect(fromHerdrKey("ctrl+b").map(keyId)).toEqual(["ctrl+b"]);
		expect(fromHerdrKey("Command+Shift+O").map(keyId)).toEqual(["cmd+shift+o"]);
		expect(fromHerdrKey("ctrl+B").map(keyId)).toEqual(["ctrl+shift+b"]);
		expect(fromHerdrKey("alt+minus").map(keyId)).toEqual(["alt+-"]);
		expect(fromHerdrKey("ctrl+plus").map(keyId)).toEqual(["ctrl+shift+="]);
		expect(fromHerdrKey("ctrl++").map(keyId)).toEqual(["ctrl+shift+="]);
		expect(fromHerdrKey("cmd+escape").map(keyId)).toEqual(["cmd+esc"]);
		expect(fromHerdrKey("alt+1..9").map(keyId)).toEqual([..."123456789"].map((digit) => `alt+${digit}`));
		expect(fromHerdrKey("prefix+n")).toEqual([]);
		expect(fromHerdrKey("")).toEqual([]);
	});

	it("reads WezTerm's assignments, and none behind its leader", () => {
		const read = (key: string, mods: string) => {
			const parsed = fromWeztermKey({ key, mods });
			return parsed && keyId(parsed);
		};
		expect(read("C", "CTRL")).toBe("ctrl+shift+c");
		expect(read("{", "SUPER")).toBe("cmd+shift+[");
		expect(read("phys:Space", "SHIFT|CTRL")).toBe("ctrl+shift+space");
		expect(read("LeftArrow", "SHIFT|ALT|CTRL")).toBe("ctrl+alt+shift+left");
		expect(read("x", "LEADER")).toBeUndefined();
		expect(read("Copy", "NONE")).toBeUndefined();
	});

	it("reads the first key of Neovim's key sequences", () => {
		const read = (sequence: string) => {
			const parsed = fromNeovimKey(sequence);
			return parsed && keyId(parsed);
		};
		expect(read("<C-W>h")).toBe("ctrl+w");
		expect(read("<C-w>")).toBe("ctrl+w");
		expect(read("<C-S-F>")).toBe("ctrl+shift+f");
		expect(read("<D-F>")).toBe("cmd+shift+f");
		expect(read("<M-C-S-O>")).toBe("ctrl+alt+shift+o");
		expect(read("<M-C-B>")).toBe("ctrl+alt+b");
		expect(read("<M-A>")).toBe("alt+shift+a");
		expect(read("<NL>")).toBe("ctrl+j");
		expect(read("<lt>")).toBe("shift+,");
		expect(read("<Del>")).toBe("delete");
		expect(read("<Space>x")).toBe("space");
		expect(read("gra")).toBe("g");
		expect(read("G")).toBe("shift+g");
		expect(read("<LeftMouse>")).toBeUndefined();
		expect(read("<Plug>(x)")).toBeUndefined();
	});

	it("reads pi's key ids, and none it names that the keymap cannot", () => {
		expect(fromPiKey("shift+ctrl+p") && keyId(fromPiKey("shift+ctrl+p") as Key)).toBe("ctrl+shift+p");
		expect(fromPiKey("ctrl+-") && keyId(fromPiKey("ctrl+-") as Key)).toBe("ctrl+-");
		expect(fromPiKey("ctrl+pageUp") && keyId(fromPiKey("ctrl+pageUp") as Key)).toBe("ctrl+pageup");
		expect(fromPiKey("escape") && keyId(fromPiKey("escape") as Key)).toBe("esc");
		expect(fromPiKey("insert")).toBeUndefined();
	});
});

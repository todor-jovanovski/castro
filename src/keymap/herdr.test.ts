import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { findExecutable } from "../processes.ts";
import { currentSection, herdrConfigPath, herdrSection, herdrTakenKeys, withSection } from "./herdr.ts";
import { parseKeymapFile } from "./keymap-file.ts";
import { keyId } from "./keys.ts";
import { NO_LAYERS, resolveKeymap } from "./resolve.ts";
import { STARTER_KEYMAP } from "./starter.ts";

const section = (file = "") => {
	const written = herdrSection(resolveKeymap(parseKeymapFile(file, "keymap.toml"), NO_LAYERS));
	if (!written) throw new Error("no section");
	return written;
};

const USER_CONFIG = 'onboarding = false\n\n[keys]\nprefix = "ctrl+a"\n\n[ui]\nsidebar_width = 30\n';

describe("herdrSection", () => {
	it("binds each global action with keys to the herdr plugin's action, with its markers inside Castro's tables", () => {
		const text = section('[global]\ngo-to-file = ["ctrl+alt+n", "ctrl+alt+shift+o"]\nfind-in-files = []\n');
		const parsed = parse(text) as { keys: { command: Record<string, unknown>[] } };
		expect(parsed.keys.command).toEqual([
			{
				key: ["ctrl+alt+a"],
				type: "plugin_action",
				command: "castro.switch-editor-agent",
				description: "Castro: Switch between this workspace's editor and agent, opening either if it is missing",
			},
			expect.objectContaining({ key: ["ctrl+alt+shift+e"], command: "castro.open-editor-beside" }),
			expect.objectContaining({ key: ["ctrl+alt+n", "ctrl+alt+shift+o"], command: "castro.go-to-file" }),
			expect.objectContaining({ key: ["ctrl+alt+t"], command: "castro.search-everywhere" }),
			expect.objectContaining({ key: ["ctrl+alt+s"], command: "castro.sessions" }),
			expect.objectContaining({ key: ["ctrl+alt+shift+m"], command: "castro.switch-account" }),
			expect.objectContaining({ key: ["ctrl+alt+4"], command: "castro.runs" }),
			expect.objectContaining({ key: ["ctrl+alt+r"], command: "castro.restart-run" }),
			expect.objectContaining({ key: ["ctrl+alt+0"], command: "castro.review" }),
		]);
		const lines = text.split("\n");
		expect(lines[0]).toBe("[[keys.command]]");
		expect(lines[1]).toMatch(/^# Castro's global shortcuts: start\./);
		expect(lines.at(-1)).toBe("# Castro's global shortcuts: end.");
	});

	it("calls only actions the herdr plugin has, one for each global action", () => {
		const manifest = parse(readFileSync(join(import.meta.dirname, "../../herdr-plugin/herdr-plugin.toml"), "utf8")) as {
			actions: { id: string }[];
		};
		const actions = manifest.actions.map((action) => action.id);
		for (const { name } of STARTER_KEYMAP.global) expect(actions, name).toContain(name);
	});

	it("is none when no global action has keys", () => {
		const none =
			"[global]\n" +
			[
				"switch-editor-agent",
				"open-editor-beside",
				"go-to-file",
				"search-everywhere",
				"find-in-files",
				"sessions",
				"switch-account",
				"runs",
				"restart-run",
				"review",
			]
				.map((name) => `${name} = []`)
				.join("\n");
		expect(herdrSection(resolveKeymap(parseKeymapFile(none, "keymap.toml"), NO_LAYERS))).toBeUndefined();
	});
});

describe("withSection", () => {
	it("puts Castro's section at the end, replaces it wherever herdr left it, and takes it out", () => {
		const added = withSection(USER_CONFIG, section());
		expect(added).toBe(`${USER_CONFIG}\n${section()}\n`);
		expect(currentSection(added)).toBe(section());
		// herdr appends a section it lacks after Castro's.
		const appended = `${added}\n[update]\nversion_check = false\n`;
		const replaced = withSection(appended, section('[global]\ngo-to-file = "ctrl+alt+n"\n'));
		expect(replaced).toBe(
			`${USER_CONFIG}\n[update]\nversion_check = false\n\n${section('[global]\ngo-to-file = "ctrl+alt+n"\n')}\n`,
		);
		expect(withSection(replaced, undefined)).toBe(`${USER_CONFIG}\n[update]\nversion_check = false\n`);
		expect(withSection("", section())).toBe(`${section()}\n`);
	});

	it("finds Castro's bindings without the end marker, and keeps the tables after them", () => {
		const broken = `${USER_CONFIG}\n${section().replace(/\n# Castro's global shortcuts: end\.$/, "")}\n\n[[keys.command]]\nkey = "cmd+g"\ntype = "shell"\ncommand = "lazygit"\n`;
		expect(withSection(broken, undefined)).toBe(
			`${USER_CONFIG}\n[[keys.command]]\nkey = "cmd+g"\ntype = "shell"\ncommand = "lazygit"\n`,
		);
	});

	it("refuses a section your configuration cannot take as TOML", () => {
		expect(() => withSection('[keys]\ncommand = [{ key = "cmd+g", command = "x" }]\n', section())).toThrow();
	});
});

describe("herdrTakenKeys", () => {
	it("takes herdr's prefix and the keys your configuration binds directly, but none behind the prefix or Castro's", () => {
		const config = `${withSection(
			`[keys]
prefix = ["ctrl+a", "f12"]
next_tab = "alt+n"
previous_tab = "prefix+p"
navigate_pane_left = "h"
focus_agent = "cmd+1..9"
remote_image_paste = "ctrl+v"

[keys.indexed]
tabs = "ctrl+shift"

[[keys.command]]
key = "cmd+g"
type = "popup"
command = "lazygit"
`,
			section(),
		)}`;
		const taken = herdrTakenKeys(config).map((taken) => `${keyId(taken.key)}: ${taken.by}`);
		expect(taken).toEqual([
			"ctrl+a: your herdr configuration's prefix",
			"f12: your herdr configuration's prefix",
			"alt+n: your herdr configuration (next_tab)",
			...[..."123456789"].map((digit) => `cmd+${digit}: your herdr configuration (focus_agent)`),
			...[..."123456789"].map((digit) => `ctrl+shift+${digit}: your herdr configuration (indexed tabs)`),
			"cmd+g: your herdr configuration (lazygit)",
		]);
		expect(herdrTakenKeys("").map((taken) => `${keyId(taken.key)}: ${taken.by}`)).toEqual(["ctrl+b: herdr's prefix"]);
	});
});

describe("herdrConfigPath", () => {
	it("finds herdr's configuration as herdr does", () => {
		expect(herdrConfigPath({ HERDR_CONFIG_PATH: "/x/c.toml" }, "/h")).toBe("/x/c.toml");
		expect(herdrConfigPath({ XDG_CONFIG_HOME: "/x" }, "/h")).toBe("/x/herdr/config.toml");
		expect(herdrConfigPath({}, "/h")).toBe("/h/.config/herdr/config.toml");
	});
});

const herdr = findExecutable("herdr", process.env.PATH);

describe.skipIf(!herdr)("Castro's section in a real herdr", { timeout: 30_000 }, () => {
	it("is configuration herdr accepts, and herdr config reset-keys takes all of it, markers included", () => {
		const root = mkdtempSync(join(tmpdir(), "castro-herdr-config-"));
		try {
			const config = join(root, "config.toml");
			writeFileSync(config, withSection(USER_CONFIG, section()));
			const env = { PATH: process.env.PATH, HOME: root, HERDR_CONFIG_PATH: config };
			expect(execFileSync(herdr as string, ["config", "check"], { env, encoding: "utf8" })).toMatch(/ok/);
			execFileSync(herdr as string, ["config", "reset-keys"], { env });
			const reset = readFileSync(config, "utf8");
			expect(reset).not.toMatch(/castro|Castro/);
			expect(currentSection(reset)).toBeUndefined();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

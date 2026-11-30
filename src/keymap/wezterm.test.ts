import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findExecutable } from "../processes.ts";
import { NO_CHANGES } from "./keymap-file.ts";
import { keyId } from "./keys.ts";
import { NO_LAYERS, resolveKeymap } from "./resolve.ts";
import {
	castroLine,
	findWezterm,
	hasLine,
	MINIMAL_CONFIG,
	parseShowKeys,
	weztermLuaFile,
	weztermTakenKeys,
	withLine,
	withoutLine,
} from "./wezterm.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-wezterm-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("withLine", () => {
	it("puts Castro's line just before the last top-level return of the configuration's variable", () => {
		const config =
			'local wezterm = require("wezterm")\nlocal c = wezterm.config_builder()\nc.font_size = 14\n\nreturn c -- done\n\n-- trailing\n';
		const placed = withLine(config);
		expect(placed).toEqual({
			config: `local wezterm = require("wezterm")\nlocal c = wezterm.config_builder()\nc.font_size = 14\n\n${castroLine("c")}\nreturn c -- done\n\n-- trailing\n`,
		});
		expect("config" in placed && withLine(placed.config)).toEqual(placed);
		expect("config" in placed && withoutLine(placed.config)).toBe(config);
	});

	it("makes no guess in a file shaped otherwise, and says where the line goes", () => {
		for (const config of [
			"return {\n  font_size = 14,\n}\n",
			"local config = {}\nreturn config\n--[[\nblock\n]]\n",
			"local function f()\n  return config\nend\nreturn f()\n",
		]) {
			const placed = withLine(config);
			expect(placed, config).toEqual({
				line: castroLine("config"),
				where: expect.stringMatching(/^just before the line/),
			});
		}
	});

	it("finds a line you added yourself, wherever it is", () => {
		const config = `local config = {}\n${castroLine("config")}\nconfig.font_size = 12\nreturn config\n`;
		expect(hasLine(config)).toBe(true);
		expect(withLine(config)).toEqual({ config });
		expect(hasLine(MINIMAL_CONFIG)).toBe(true);
	});
});

describe("findWezterm", () => {
	it("takes the configuration WezTerm names to its panes, or the first its own search finds", () => {
		const home = join(root, "home");
		expect(findWezterm({ PATH: "", WEZTERM_CONFIG_FILE: "/x/w.lua" }, home)?.configFile).toBe("/x/w.lua");
		const cli = join(root, "bin", "wezterm");
		execFileSync("mkdir", ["-p", join(root, "bin"), join(home, ".config", "wezterm")]);
		writeFileSync(cli, "#!/bin/sh\n");
		chmodSync(cli, 0o755);
		expect(findWezterm({ PATH: join(root, "bin") }, home)).toEqual({ cli, configFile: join(home, ".wezterm.lua") });
		writeFileSync(join(home, ".wezterm.lua"), "");
		writeFileSync(join(home, ".config", "wezterm", "wezterm.lua"), "");
		expect(findWezterm({ WEZTERM_EXECUTABLE_DIR: join(root, "bin") }, home)).toEqual({
			cli,
			configFile: join(home, ".config", "wezterm", "wezterm.lua"),
		});
	});
});

describe("parseShowKeys", () => {
	it("reads the direct assignments, escaped keys included, and none of the key tables", () => {
		const shown = parseShowKeys(`return {
  keys = {
    { key = 'Tab', mods = 'CTRL', action = act.ActivateTabRelative(1) },
    { key = '\\'', mods = 'SHIFT|ALT|CTRL', action = act.SplitVertical{ domain =  'CurrentPaneDomain' } },
    { key = '\\\\', mods = 'SUPER', action = act.Nop },
  },
  key_tables = {
    copy_mode = {
      { key = 'Tab', mods = 'NONE', action = act.CopyMode 'MoveForwardWord' },
    },
  },
}`);
		expect(shown).toEqual([
			{ key: "Tab", mods: "CTRL", action: "ActivateTabRelative(1)" },
			{ key: "'", mods: "SHIFT|ALT|CTRL", action: "SplitVertical{ domain =  'CurrentPaneDomain' }" },
			{ key: "\\", mods: "SUPER", action: "Nop" },
		]);
	});
});

/** A wezterm that prints its defaults, and for a configuration the keys it adds, writing the leader it reports. */
function fakeWezterm(added: string, leader?: string): string {
	const cli = join(root, "wezterm");
	const defaults = "    { key = 't', mods = 'SUPER', action = act.SpawnTab 'CurrentPaneDomain' },";
	writeFileSync(
		cli,
		`#!/bin/sh
echo "return {"; echo "  keys = {"; echo "${defaults}"
if [ "$1" = --config-file ]; then
  printf '%s\\n' "${added}"
  ${leader ? `printf '%s' '{"leader":${leader}}' > "$CASTRO_WEZTERM_REPORT"` : ""}
fi
echo "  },"; echo "}"
`,
	);
	chmodSync(cli, 0o755);
	return cli;
}

describe("weztermTakenKeys", { timeout: 30_000 }, () => {
	it("takes the keys your configuration adds, its leader, and WezTerm's Mac conventions", async () => {
		const configFile = join(root, "wezterm.lua");
		writeFileSync(configFile, "");
		const cli = fakeWezterm(
			"    { key = 'e', mods = 'SUPER', action = act.SpawnWindow },\n    { key = 'x', mods = 'LEADER', action = act.Nop },",
			'{"key":"a","mods":"CTRL"}',
		);
		const found = await weztermTakenKeys({ cli, configFile }, {});
		expect(found.taken.map((taken) => `${keyId(taken.key)}: ${taken.by}`)).toEqual([
			"cmd+c: WezTerm (copy, as on every Mac)",
			"cmd+v: WezTerm (paste, as on every Mac)",
			"cmd+q: WezTerm (quit, as on every Mac)",
			"cmd+h: WezTerm (hide, as on every Mac)",
			"cmd+m: WezTerm (minimize, as on every Mac)",
			"cmd+e: your WezTerm configuration (SpawnWindow)",
			"ctrl+a: your WezTerm configuration's leader key",
		]);
		expect(found.defaults).toEqual([{ key: "t", mods: "SUPER", action: "SpawnTab 'CurrentPaneDomain'" }]);
		expect(found.notes).toEqual([]);
	});

	it("says so, rather than fail, when WezTerm cannot list its keys", async () => {
		const cli = join(root, "wezterm");
		writeFileSync(cli, "#!/bin/sh\necho 'wezterm: broken' >&2\nexit 1\n");
		chmodSync(cli, 0o755);
		const found = await weztermTakenKeys({ cli, configFile: join(root, "wezterm.lua") }, {});
		expect(found.notes).toEqual([
			"WezTerm could not list its own keys, so Castro could not check yours: wezterm: broken",
		]);
		expect(found.taken.map((taken) => keyId(taken.key))).toEqual(["cmd+c", "cmd+v", "cmd+q", "cmd+h", "cmd+m"]);
	});

	it("says so when a leader cannot be read without Castro's line", async () => {
		const configFile = join(root, "wezterm.lua");
		writeFileSync(configFile, "");
		const cli = fakeWezterm("    { key = 'x', mods = 'LEADER', action = act.Nop },");
		const found = await weztermTakenKeys({ cli, configFile }, {});
		expect(found.notes).toEqual([expect.stringMatching(/has a leader key/)]);
	});
});

const wezterm = findExecutable("wezterm", process.env.PATH);

describe.skipIf(!wezterm)("Castro's file in a real WezTerm", { timeout: 30_000 }, () => {
	it("turns on the Kitty keyboard protocol and removes WezTerm's own keys for the keymap's keys", () => {
		const home = join(root, "home");
		const castroFile = join(home, ".castro", "keys", "wezterm.lua");
		execFileSync("mkdir", ["-p", join(home, ".castro", "keys")]);
		writeFileSync(castroFile, weztermLuaFile(resolveKeymap(NO_CHANGES, NO_LAYERS), castroFile));
		const configFile = join(root, "wezterm.lua");
		writeFileSync(configFile, MINIMAL_CONFIG);
		const env = { PATH: process.env.PATH, HOME: home };
		const show = (args: string[]) => parseShowKeys(execFileSync(wezterm as string, args, { env, encoding: "utf8" }));
		const ids = (keys: ReturnType<typeof show>) => keys.map((key) => `${key.key} ${key.mods}`);
		const defaults = ids(show(["-n", "show-keys", "--lua"]));
		const effective = ids(show(["--config-file", configFile, "show-keys", "--lua"]));
		for (const removed of ["t SUPER", "w SUPER", "1 SUPER", "Tab CTRL", "Enter ALT"]) {
			expect(defaults).toContain(removed);
			expect(effective).not.toContain(removed);
		}
		for (const kept of ["c SUPER", "v SUPER", "q SUPER", "[ SHIFT|SUPER"]) expect(effective).toContain(kept);

		const report = join(root, "report.json");
		execFileSync(wezterm as string, ["--config-file", configFile, "show-keys", "--lua"], {
			env: { ...env, CASTRO_WEZTERM_REPORT: report },
		});
		expect(JSON.parse(readFileSync(report, "utf8"))).toEqual(expect.any(Object));
		expect(ids(show(["--config-file", configFile, "show-keys", "--lua"]))).toEqual(effective);
	});
});

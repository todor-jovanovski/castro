import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { leaveOtherTools } from "./earlier-versions.ts";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "castro-earlier-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Runs it with a herdr that answers as given, or none, and returns what it says. */
async function leave(herdr?: string): Promise<string[]> {
	const bin = join(home, "herdr");
	if (herdr) writeFileSync(bin, `#!/bin/sh\n${herdr}\n`, { mode: 0o755 });
	const said: string[] = [];
	await leaveOtherTools((line) => said.push(line), { PATH: "/usr/bin:/bin", HERDR_BIN_PATH: bin }, home);
	return said;
}

function write(path: string, text: string): string {
	const file = join(home, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
}

/** As Castro 0.9.1 wrote it. */
const LINE = `do local castro = require("wezterm").home_dir .. "/.castro/keys/wezterm.lua"; local file = io.open(castro); if file then file:close(); dofile(castro)(config) end end -- Castro's keys; castro keys --remove takes this line out`;
const SECTION = `[[keys.command]]
# Castro's global shortcuts: start. castro keys writes them from Castro's keymap; castro keys --remove takes them out.
key = ["ctrl+alt+a"]
type = "plugin_action"
command = "castro.switch-editor-agent"

[[keys.command]]
key = ["ctrl+alt+0"]
type = "plugin_action"
command = "castro.review"
# Castro's global shortcuts: end.`;

it("takes Castro's line and section out of your configuration, and a copy that says nothing more", async () => {
	const wezterm = write(".wezterm.lua", `local config = {}\nconfig.font_size = 13\n${LINE}\nreturn config\n`);
	write(".wezterm.lua.before-castro", "local config = {}\nconfig.font_size = 13\nreturn config\n");
	// herdr has written a section of its own after Castro's since.
	const herdr = write(".config/herdr/config.toml", `onboarding = false\n\n${SECTION}\n\n[ui]\nsidebar_width = 30\n`);
	write(".config/herdr/config.toml.before-castro", "onboarding = false\n");

	expect(await leave()).toEqual([
		`Took Castro's line out of ${wezterm}, as Castro sets no keys now.`,
		`Took Castro's shortcuts out of ${herdr}, as Castro has no herdr plugin now.`,
	]);
	expect(readFileSync(wezterm, "utf8")).toBe("local config = {}\nconfig.font_size = 13\nreturn config\n");
	expect(readFileSync(herdr, "utf8")).toBe("onboarding = false\n\n[ui]\nsidebar_width = 30\n");
	expect(existsSync(`${wezterm}.before-castro`)).toBe(false);
	expect(existsSync(`${herdr}.before-castro`)).toBe(true);
	expect(await leave()).toEqual([]);
});

it("unlinks the herdr plugin where herdr runs, and says how to where it does not", async () => {
	const list = (plugins: string) => `if [ "$2" = list ]; then echo '{"result":{"plugins":[${plugins}]}}'; exit; fi`;
	expect(await leave(list(""))).toEqual([]);
	expect(await leave(`${list('{"id":"castro"}')}\necho '{"result":{"removed":true}}'`)).toEqual([
		"Unlinked Castro's plugin from herdr.",
	]);
	expect(await leave(`${list('{"id":"castro"}')}\nexit 1`)).toEqual([
		"herdr still lists Castro's plugin, which it unlinks only while it runs: herdr plugin unlink castro",
	]);
});

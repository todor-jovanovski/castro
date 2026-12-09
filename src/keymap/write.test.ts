// Writing the keymap into every tool, in a throwaway home with stand-ins for WezTerm's and herdr's command lines, so
// nothing here reads or writes your own configuration.
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installLayout } from "../setup/install-layout.ts";
import { currentSection } from "./herdr.ts";
import { keysPaths, readKeysState, updateKeysState } from "./places.ts";
import { castroLine } from "./wezterm.ts";
import { checkHerdrKeys, type KeysRuntime, removePlaces, writeKeys } from "./write.ts";

let root: string;
let home: string;
let runtime: KeysRuntime;
let weztermConfig: string;
let herdrConfig: string;

const WEZTERM_CONFIG = 'local wezterm = require("wezterm")\nlocal config = {}\nconfig.font_size = 13\nreturn config\n';
const HERDR_CONFIG = "onboarding = false\n\n[ui]\nsidebar_width = 30\n";

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-keys-")));
	home = join(root, "home");
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	// WezTerm with two defaults, cmd+t and ctrl+tab, and a configuration that adds ctrl+alt+e and ctrl+left, which pi
	// uses.
	writeFileSync(
		join(bin, "wezterm"),
		`#!/bin/sh
echo "return {"; echo "  keys = {"
echo "    { key = 't', mods = 'SUPER', action = act.SpawnTab 'CurrentPaneDomain' },"
echo "    { key = 'Tab', mods = 'CTRL', action = act.ActivateTabRelative(1) },"
if [ "$1" = --config-file ]; then
  echo "    { key = 'e', mods = 'ALT|CTRL', action = act.SpawnWindow },"
  echo "    { key = 'LeftArrow', mods = 'CTRL', action = act.ActivateTabRelative(-1) },"
fi
echo "  },"; echo "}"
`,
	);
	// herdr with no running sessions.
	writeFileSync(join(bin, "herdr"), `#!/bin/sh\necho '{"sessions":[]}'\n`);
	for (const program of ["wezterm", "herdr"]) chmodSync(join(bin, program), 0o755);
	weztermConfig = join(home, ".config", "wezterm", "wezterm.lua");
	herdrConfig = join(home, ".config", "herdr", "config.toml");
	mkdirSync(join(home, ".config", "wezterm"), { recursive: true });
	mkdirSync(join(home, ".config", "herdr"), { recursive: true });
	writeFileSync(weztermConfig, WEZTERM_CONFIG);
	writeFileSync(herdrConfig, HERDR_CONFIG);
	const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home };
	runtime = {
		paths: keysPaths(home, env),
		env,
		herdr: { bin: join(bin, "herdr"), env },
		build: "1.0.0+test",
		macos: () => [],
	};
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

// Each write starts WezTerm's and herdr's stand-ins a few times, which a machine busy with the whole suite can slow past
// vitest's default of five seconds.
const SPAWNS = { timeout: 30_000 };

const agree = () => updateKeysState(runtime.paths, (state) => ({ ...state, places: "agreed" }));

describe("writeKeys", SPAWNS, () => {
	it("writes only Castro's own files until you agree to its places", async () => {
		const written = await writeKeys(runtime, { refuse: true });
		expect(written).toMatchObject({ written: true, changed: true, refusals: [] });
		const editor = JSON.parse(readFileSync(runtime.paths.editor, "utf8"));
		expect(editor.actions).toContainEqual({
			name: "go-to-declaration",
			description: "Go to declaration",
			keys: ["<M-C-B>"],
			shortcuts: ["ctrl+alt+b"],
		});
		expect(readFileSync(runtime.paths.piKeybindings, "utf8")).toBe("{}\n");
		// Castro's own agent shortcuts are no pi action, so they have a key file of their own.
		expect(JSON.parse(readFileSync(runtime.paths.agent, "utf8"))).toEqual({
			actions: [
				{
					name: "toggle-unfocused",
					description: "Toggle unfocused, which leaves the location line out of your messages",
					keys: ["ctrl+shift+alt+u"],
				},
				{
					name: "toggle-ask",
					description: "Toggle ask before editing, which has each edit of the agent's wait for you to accept it",
					keys: ["ctrl+shift+alt+p"],
				},
				{
					name: "move-to-background",
					description: "Move the command the agent runs to the background, where it runs on while the agent goes on",
					keys: ["ctrl+alt+b"],
				},
			],
		});
		const castroWezterm = readFileSync(runtime.paths.wezterm, "utf8");
		expect(castroWezterm).toContain('{ key = "Tab", mods = "CTRL" }, -- ctrl+tab');
		// WezTerm keeps its Cmd keys, which the keymap leaves alone.
		expect(castroWezterm).not.toContain('mods = "SUPER"');
		// pi's own keys are taken from WezTerm, but for those your configuration binds, which a removal would replace.
		expect(castroWezterm).toContain("-- ctrl+shift+f");
		expect(castroWezterm).not.toContain("-- ctrl+left");
		expect(readFileSync(runtime.paths.herdrSection, "utf8")).toContain('command = "castro.go-to-file"');
		expect(readFileSync(weztermConfig, "utf8")).toBe(WEZTERM_CONFIG);
		expect(readFileSync(herdrConfig, "utf8")).toBe(HERDR_CONFIG);
		expect(written.summary).toContainEqual(
			expect.stringMatching(/recent-files: ctrl\+alt\+e, taken by your WezTerm configuration/),
		);
		expect(written.details).toContainEqual(
			expect.stringMatching(
				/^WezTerm: Castro's line is not in .*, so WezTerm keeps its own ctrl\+tab, and passes keys such as \S+ on only with enable_kitty_keyboard on;/,
			),
		);
		expect(readKeysState(runtime.paths)).toMatchObject({ build: "1.0.0+test", piWritten: true });
		expect((await writeKeys(runtime, { refuse: true })).changed).toBe(false);
	});

	it("adds its line and section once you agree, backing each file up first, and only once", async () => {
		agree();
		const written = await writeKeys(runtime, { refuse: true });
		expect(readFileSync(weztermConfig, "utf8")).toBe(
			WEZTERM_CONFIG.replace("return config\n", `${castroLine("config")}\nreturn config\n`),
		);
		expect(currentSection(readFileSync(herdrConfig, "utf8"))).toBe(readFileSync(runtime.paths.herdrSection, "utf8"));
		expect(readFileSync(`${weztermConfig}.before-castro`, "utf8")).toBe(WEZTERM_CONFIG);
		expect(readFileSync(`${herdrConfig}.before-castro`, "utf8")).toBe(HERDR_CONFIG);
		expect(written.summary).toContainEqual(expect.stringMatching(/^WezTerm: added Castro's line/));
		expect(written.summary).toContainEqual(expect.stringMatching(/^herdr: wrote Castro's section/));

		writeFileSync(runtime.paths.keymapFile, '[global]\ngo-to-file = "ctrl+alt+n"\n');
		const again = await writeKeys(runtime, { refuse: true });
		expect(again.changed).toBe(true);
		expect(readFileSync(herdrConfig, "utf8")).toContain('key = ["ctrl+alt+n"]');
		expect(existsSync(`${herdrConfig}.before-castro.2`)).toBe(false);
	});

	it("refuses a key of yours that is taken and writes nothing, or leaves it out on an update", async () => {
		mkdirSync(join(home, ".castro"), { recursive: true });
		writeFileSync(runtime.paths.keymapFile, '[editor]\ngo-to-line = "ctrl+alt+e"\n');
		const refused = await writeKeys(runtime, { refuse: true });
		expect(refused.written).toBe(false);
		expect(refused.refusals.map((refusal) => refusal.takenBy)).toEqual([
			[
				{
					layer: "terminal",
					by: "your WezTerm configuration (SpawnWindow)",
					fix: "take it out of your WezTerm configuration",
				},
			],
		]);
		expect(existsSync(runtime.paths.editor)).toBe(false);

		const leftOut = await writeKeys(runtime, { refuse: false });
		expect(leftOut.written).toBe(true);
		expect(leftOut.summary[0]).toMatch(/^Your keys left out/);
		const editor = JSON.parse(readFileSync(runtime.paths.editor, "utf8"));
		expect(editor.actions.find((action: { name: string }) => action.name === "go-to-line").keys).toEqual([]);
	});

	it("keeps a pi keybindings.json Castro did not write as a backup, the first time only", async () => {
		mkdirSync(join(home, ".castro", "agent"), { recursive: true });
		writeFileSync(runtime.paths.piKeybindings, '{ "app.model.select": "ctrl+m" }\n');
		writeFileSync(runtime.paths.keymapFile, '[agent]\n"app.model.select" = "ctrl+alt+k"\n');
		const written = await writeKeys(runtime, { refuse: true });
		expect(readFileSync(`${runtime.paths.piKeybindings}.before-castro`, "utf8")).toBe(
			'{ "app.model.select": "ctrl+m" }\n',
		);
		expect(JSON.parse(readFileSync(runtime.paths.piKeybindings, "utf8"))).toEqual({
			"app.model.select": ["ctrl+alt+k"],
		});
		expect(written.summary).toContainEqual(expect.stringMatching(/is kept as .*before-castro/));
		writeFileSync(runtime.paths.piKeybindings, "{}\n");
		expect((await writeKeys(runtime, { refuse: true })).changed).toBe(true);
		expect(JSON.parse(readFileSync(runtime.paths.piKeybindings, "utf8"))).toEqual({
			"app.model.select": ["ctrl+alt+k"],
		});
		expect(existsSync(`${runtime.paths.piKeybindings}.before-castro.2`)).toBe(false);
		expect((await writeKeys(runtime, { refuse: true })).changed).toBe(false);
	});
});

describe("writeKeys in a terminal Castro cannot configure", SPAWNS, () => {
	it("says what the terminal needs to pass the keys on", async () => {
		const written = await writeKeys({ ...runtime, env: { ...runtime.env, TERM_PROGRAM: "ghostty" } }, { refuse: true });
		const line = written.summary.find((text) => text.startsWith("Ghostty"));
		expect(line).toMatch(
			/^Ghostty is not a terminal Castro can configure yet, so keys with Option arrive only if it passes Option on as Alt, and these only with its Kitty keyboard protocol on: .*\bctrl\+alt\+shift\+o\b.*\. Castro configures WezTerm\.$/,
		);
		expect(line).not.toMatch(/\bctrl\+alt\+b\b/);
	});
});

describe("writeKeys when a tool fails", SPAWNS, () => {
	it("writes the keys all the same, and says what failed", async () => {
		agree();
		writeFileSync(runtime.herdr.bin, "#!/bin/sh\necho 'herdr: broken' >&2\nexit 1\n");
		const written = await writeKeys(
			{ ...runtime, neovim: { neovim: join(root, "no-neovim"), configHome: root, plugins: root } },
			{ refuse: true },
		);
		expect(written.written).toBe(true);
		expect(currentSection(readFileSync(herdrConfig, "utf8"))).toBeDefined();
		expect(written.summary).toContainEqual(
			expect.stringMatching(/^herdr could not reload its configuration in its sessions/),
		);
		expect(written.summary).toContainEqual(expect.stringMatching(/^The keys Neovim uses were not checked/));
	});
});

describe("removePlaces", SPAWNS, () => {
	it("takes Castro's line and section out, and remembers that you said no", async () => {
		agree();
		await writeKeys(runtime, { refuse: true });
		const lines = await removePlaces(runtime);
		expect(lines).toContainEqual(expect.stringMatching(/^WezTerm: took Castro's line out/));
		expect(readFileSync(weztermConfig, "utf8")).toBe(WEZTERM_CONFIG);
		expect(readFileSync(herdrConfig, "utf8")).toBe(HERDR_CONFIG);
		expect(readKeysState(runtime.paths).places).toBe("declined");
		expect(existsSync(runtime.paths.editor)).toBe(true);
	});
});

describe("checkHerdrKeys", SPAWNS, () => {
	it("writes Castro's section again after herdr config reset-keys took it, as you agreed", async () => {
		agree();
		await writeKeys(runtime, { refuse: true });
		expect(await checkHerdrKeys(runtime)).toMatchObject({ ok: true, fixed: false });
		writeFileSync(herdrConfig, HERDR_CONFIG);
		const finding = await checkHerdrKeys(runtime);
		expect(finding).toMatchObject({ ok: true, fixed: true });
		expect(finding.message).toMatch(/castro keys --remove drops it for good/);
		expect(currentSection(readFileSync(herdrConfig, "utf8"))).toBe(readFileSync(runtime.paths.herdrSection, "utf8"));
	});

	it("creates no herdr configuration once herdr is gone", async () => {
		agree();
		await writeKeys(runtime, { refuse: true });
		rmSync(herdrConfig);
		rmSync(runtime.herdr.bin);
		expect(await checkHerdrKeys(runtime)).toEqual({
			ok: true,
			fixed: false,
			message: "herdr is not installed, so Castro has no section to keep there.",
		});
		expect(existsSync(herdrConfig)).toBe(false);
	});

	it("leaves herdr's configuration alone until you agree", async () => {
		await writeKeys(runtime, { refuse: true });
		expect(await checkHerdrKeys(runtime)).toMatchObject({ ok: true, fixed: false });
		expect(readFileSync(herdrConfig, "utf8")).toBe(HERDR_CONFIG);
	});

	it("writes the keys whole again when another version wrote them, unless another version is current", async () => {
		agree();
		await writeKeys({ ...runtime, build: "0.9.0+old" }, { refuse: true });
		const finding = await checkHerdrKeys(runtime);
		expect(finding).toMatchObject({ ok: true, fixed: true });
		expect(finding.message).toMatch(/written by Castro 0\.9\.0\+old/);
		expect(readKeysState(runtime.paths).build).toBe("1.0.0+test");

		const layout = installLayout(home);
		mkdirSync(layout.root, { recursive: true });
		writeFileSync(layout.currentFile, "2.0.0+new\n");
		writeFileSync(herdrConfig, HERDR_CONFIG);
		expect(await checkHerdrKeys(runtime)).toEqual({
			ok: true,
			fixed: false,
			message: "Castro 2.0.0+new, the current version, keeps its own keys.",
		});
		expect(readFileSync(herdrConfig, "utf8")).toBe(HERDR_CONFIG);
	});
});

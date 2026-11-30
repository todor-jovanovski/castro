// castro keys and the one-time question about Castro's places in WezTerm's and herdr's configuration, on the built
// package (the spec's "Keybindings"), with WezTerm's and herdr's configuration in the sandbox's home.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect } from "vitest";
import { keysPaths } from "../../src/keymap/places.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

const WEZTERM = "local config = {}\nconfig.font_size = 13\nreturn config\n";
const HERDR = "onboarding = false\n";

/** WezTerm's and herdr's configuration in the sandbox's home, and the question not answered yet. */
function configurations(sandbox: CastroSandbox): { wezterm: string; herdr: string } {
	const wezterm = join(sandbox.home, ".wezterm.lua");
	const herdr = join(sandbox.home, ".config", "herdr", "config.toml");
	mkdirSync(dirname(herdr), { recursive: true });
	writeFileSync(wezterm, WEZTERM);
	writeFileSync(herdr, HERDR);
	rmSync(keysPaths(sandbox.home).state);
	return { wezterm, herdr };
}

const places = (sandbox: CastroSandbox) =>
	(JSON.parse(readFileSync(keysPaths(sandbox.home).state, "utf8")) as { places?: string }).places;

describe("the question about Castro's places", () => {
	test("is asked once, before the first interactive session, and adds them when you agree", async ({ sandbox }) => {
		const { wezterm, herdr } = configurations(sandbox);
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const first = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await first.waitForScreen("Castro's keys need");
			first.write("\r");
			await first.waitForScreen("escape interrupt", 20_000);
			first.write("\x04");
			await first.waitForExit();
		} finally {
			first.dispose();
		}
		expect(places(sandbox)).toBe("agreed");
		expect(readFileSync(wezterm, "utf8")).toContain("/.castro/keys/wezterm.lua");
		expect(readFileSync(herdr, "utf8")).toContain('command = "castro.go-to-file"');
		expect(readFileSync(`${herdr}.before-castro`, "utf8")).toBe(HERDR);

		const second = sandbox.startTerminal(model.args, { env: model.env });
		try {
			expect(await second.waitForScreen("escape interrupt", 20_000)).not.toContain("Castro's keys need");
			second.write("\x04");
			await second.waitForExit();
		} finally {
			second.dispose();
		}
	});

	test("remembers a no, and leaves WezTerm's and herdr's configuration alone", async ({ sandbox }) => {
		const { wezterm, herdr } = configurations(sandbox);
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const first = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await first.waitForScreen("Castro's keys need");
			first.write("\x1b[B\r");
			await first.waitForScreen("escape interrupt", 20_000);
			first.write("\x04");
			await first.waitForExit();
		} finally {
			first.dispose();
		}
		expect(places(sandbox)).toBe("declined");
		expect(readFileSync(wezterm, "utf8")).toBe(WEZTERM);
		expect(readFileSync(herdr, "utf8")).toBe(HERDR);
	});
});

describe("the agent's check of Castro's section in herdr's configuration", () => {
	test("writes it again once herdr config reset-keys took it out, and says so", async ({ sandbox }) => {
		const { herdr } = configurations(sandbox);
		const agreed = await sandbox.run(["keys", "--yes"]);
		expect(agreed.status, agreed.stderr).toBe(0);
		// As herdr config reset-keys leaves it.
		writeFileSync(herdr, HERDR);
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(/was\s+missing\s+or\s+out\s+of\s+date/, 20_000);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
		expect(readFileSync(herdr, "utf8")).toContain('command = "castro.go-to-file"');
	});
});

describe("castro keys", () => {
	test("writes Castro's own files only until you agree, adds its places with --yes, and takes them out", async ({
		sandbox,
	}) => {
		const { wezterm, herdr } = configurations(sandbox);
		const written = await sandbox.run(["keys"]);
		expect(written.status, written.stderr).toBe(0);
		expect(written.stdout).toContain("Created");
		expect(written.stdout).toContain("Without a terminal to ask in, castro keys writes only Castro's own files");
		expect(existsSync(join(sandbox.home, ".castro", "keymap.toml"))).toBe(true);
		expect(readFileSync(join(sandbox.agentDir, "keybindings.json"), "utf8")).toBe("{}\n");
		expect(readFileSync(wezterm, "utf8")).toBe(WEZTERM);

		const agreed = await sandbox.run(["keys", "--yes"]);
		expect(agreed.status, agreed.stderr).toBe(0);
		expect(agreed.stdout).toContain(`WezTerm: added Castro's line to ${wezterm}`);
		expect(agreed.stdout).toContain(`herdr: wrote Castro's section at the end of ${herdr}`);
		expect(places(sandbox)).toBe("agreed");

		const removed = await sandbox.run(["keys", "--remove"]);
		expect(removed.status, removed.stderr).toBe(0);
		expect(readFileSync(wezterm, "utf8")).toBe(WEZTERM);
		expect(readFileSync(herdr, "utf8")).toBe(HERDR);
		expect(places(sandbox)).toBe("declined");
		expect(readFileSync(join(sandbox.home, ".castro", "logs", "castro.log"), "utf8")).toMatch(
			/keys: castro keys --remove/,
		);
	});

	test("refuses a key of yours that is taken, writing nothing, and says how to free it", async ({ sandbox }) => {
		writeFileSync(
			join(sandbox.home, ".castro", "keymap.toml"),
			'[editor]\ngo-to-line = "cmd+tab"\n[agent]\n"app.model.select" = "ctrl+alt+shift+o"\n',
		);
		const refused = await sandbox.run(["keys"]);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain("castro keys wrote nothing");
		expect(refused.stderr).toContain(
			"[editor] go-to-line: cmd+tab is taken by macOS (the app switcher).\n    Choose another key.",
		);
		expect(refused.stderr).not.toContain("app.model.select");
		expect(existsSync(keysPaths(sandbox.home).editor)).toBe(false);

		// Your key takes the starter keymap's, which is left out.
		const listed = await sandbox.run(["keys", "--list"]);
		expect(listed.stdout).toMatch(/go-to-line +none \(yours\) +Go to line\n +refused: cmd\+tab, taken by macOS/);
		expect(listed.stdout).toMatch(
			/go-to-file +none +Go to file\n +left out: ctrl\+alt\+shift\+o, taken by your agent app\.model\.select/,
		);
	});

	test("names the closest action and key for those it does not know", async ({ sandbox }) => {
		writeFileSync(join(sandbox.home, ".castro", "keymap.toml"), '[editor]\ngo-to-lin = "comand+l"\n');
		const refused = await sandbox.run(["keys"]);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain("go-to-lin: the editor section has no action go-to-lin; did you mean go-to-line?");
	});
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pluginLockfile } from "../src/editor/plugins.ts";
import { readToolLockfile, toolLockfilePath } from "../src/editor/tools/lockfile.ts";
import { readCiTools } from "./ci-tools.ts";
import { repoDir } from "./paths.ts";
import { PLUGIN_FILE_SOURCES, TOOL_SOURCES } from "./tool-sources.ts";

describe("the repository's lockfiles", () => {
	it("pin every tool Castro configures, and nothing else", () => {
		const lockfile = readToolLockfile(repoDir);
		expect(Object.keys(lockfile.tools).sort()).toEqual(Object.keys(TOOL_SOURCES).sort());
		expect(Object.keys(lockfile.pluginFiles).sort()).toEqual(Object.keys(PLUGIN_FILE_SOURCES).sort());
	});

	it("pin plugin files only for plugins the plugin lockfile has", () => {
		const { plugins } = JSON.parse(readFileSync(pluginLockfile(repoDir), "utf8")) as { plugins: object };
		for (const plugin of Object.keys(readToolLockfile(repoDir).pluginFiles))
			expect(Object.keys(plugins)).toContain(plugin);
	});

	it("pin for CI the oldest herdr the plugin supports, and an SDK the C# fixture takes", () => {
		const manifest = readFileSync(join(repoDir, "herdr-plugin", "herdr-plugin.toml"), "utf8");
		const minimum = /^min_herdr_version = "([^"]+)"$/m.exec(manifest)?.[1];
		const tools = readCiTools();
		expect(tools.herdrMinimum.version).toBe(minimum);
		const { sdk } = JSON.parse(readFileSync(join(repoDir, "test", "fixtures", "csharp", "global.json"), "utf8")) as {
			sdk: { version: string; rollForward: string };
		};
		expect(sdk.rollForward).toBe("latestFeature");
		const [fixtureMajor, fixtureMinor] = sdk.version.split(".");
		const [major, minor] = tools.dotnetSdk.split(".");
		expect([major, minor]).toEqual([fixtureMajor, fixtureMinor]);
	});

	it("are refused when an entry could write outside its folder or has no hash", () => {
		const lockfile = JSON.parse(readFileSync(toolLockfilePath(repoDir), "utf8"));
		const check = (change: (copy: typeof lockfile) => void) => {
			const copy = structuredClone(lockfile);
			change(copy);
			return () => readToolLockfileFrom(copy);
		};
		expect(check((copy) => (copy.tools.ruff.commands.ruff.path = "../escape"))).toThrow("leaves its folder");
		expect(check((copy) => delete copy.parsers.c_sharp.sha256)).toThrow("without a SHA-256");
		expect(check((copy) => (copy.registry.url = "http://example.com/registry.json.zip"))).toThrow("https");
	});
});

/** Validates a lockfile as readToolLockfile does, from a copy in a throwaway config home. */
function readToolLockfileFrom(lockfile: unknown): void {
	const home = mkdtempSync(join(tmpdir(), "castro-lockfile-"));
	try {
		mkdirSync(join(home, "nvim"));
		writeFileSync(toolLockfilePath(home), JSON.stringify(lockfile));
		readToolLockfile(home);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

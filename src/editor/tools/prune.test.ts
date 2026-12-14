import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LockedTool, type ToolLockfile, toolFolderName } from "./lockfile.ts";
import { MASON_DIR, MASON_REGISTRY_DIR, pruneTools } from "./prune.ts";

let toolsDir: string;

beforeEach(() => {
	toolsDir = realpathSync(mkdtempSync(join(tmpdir(), "castro-prune-")));
});

afterEach(() => rmSync(toolsDir, { recursive: true, force: true }));

const tool = (version: string): LockedTool => ({
	source: "npm",
	version,
	package: "tool",
	commands: {},
	packageLock: {},
});

function lockfile(tag: string, tools: Record<string, LockedTool>): ToolLockfile {
	const registry = { tag, url: "https://example.com/registry.json.zip", sha256: "0".repeat(64) };
	return { registry, tools, parsers: {}, pluginFiles: {} };
}

/** A registry release as ensureRegistry lays it out, naming these versions. */
function registry(tag: string, versions: Record<string, string>): void {
	const dir = join(toolsDir, MASON_REGISTRY_DIR, tag, "registries", "github", "mason-org", "mason-registry");
	mkdirSync(dir, { recursive: true });
	const packages = Object.entries(versions).map(([name, version]) => ({
		name,
		source: { id: `pkg:npm/${name}@${version}` },
	}));
	writeFileSync(join(dir, "registry.json"), JSON.stringify(packages));
}

const folders = (...path: string[]) => readdirSync(join(toolsDir, ...path)).sort();

describe("pruneTools", () => {
	it("keeps the tools a kept lockfile pins, and what is being installed", () => {
		const [kept, gone] = [tool("2.0.0"), tool("1.0.0")];
		for (const folder of [toolFolderName("tool", kept), toolFolderName("tool", gone), ".staging-x", "x.lock"]) {
			mkdirSync(join(toolsDir, folder));
		}
		pruneTools(toolsDir, [lockfile("new", { tool: kept })], []);
		expect(folders()).toEqual([".staging-x", toolFolderName("tool", kept), "x.lock"].sort());
	});

	it("keeps a kept tool with an overlay's files over it, and drops a gone tool's", () => {
		const [kept, gone] = [tool("2.0.0"), tool("1.0.0")];
		const overlaid = `${toolFolderName("tool", kept)}+0123abcd`;
		for (const folder of [toolFolderName("tool", kept), overlaid, `${toolFolderName("tool", gone)}+0123abcd`]) {
			mkdirSync(join(toolsDir, folder));
		}
		pruneTools(toolsDir, [lockfile("new", { tool: kept })], []);
		expect(folders()).toEqual([toolFolderName("tool", kept), overlaid].sort());
	});

	it("removes what installs that no longer run left behind", () => {
		const ended = spawnSync("/usr/bin/true").pid;
		const [running, killed, recent, old] = [
			`.staging-${process.pid}-a`,
			`.staging-${ended}-b`,
			".staging-recent",
			".staging-old",
		];
		for (const folder of [running, killed, recent, old]) mkdirSync(join(toolsDir, folder));
		// An earlier Castro's staging folder records no process, so only its age says it was left behind.
		const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
		utimesSync(join(toolsDir, old), twoDaysAgo, twoDaysAgo);
		pruneTools(toolsDir, [lockfile("new", {})], []);
		expect(folders()).toEqual([running, recent].sort());
	});

	it("keeps your servers at the versions the kept registries name, and their registries", () => {
		registry("old", { taplo: "0.9.0", gopls: "1.0.0" });
		registry("new", { taplo: "0.10.0", gopls: "1.1.0" });
		registry("older", { taplo: "0.8.0" });
		for (const folder of ["taplo@0.8.0", "taplo@0.9.0", "taplo@0.10.0", "gopls@1.1.0"]) {
			mkdirSync(join(toolsDir, MASON_DIR, folder), { recursive: true });
		}
		pruneTools(toolsDir, [lockfile("old", {}), lockfile("new", {})], ["taplo"]);
		expect(folders(MASON_REGISTRY_DIR)).toEqual(["new", "old"]);
		expect(folders(MASON_DIR)).toEqual(["taplo@0.10.0", "taplo@0.9.0"]);
	});

	it("keeps every version of your servers while a kept registry has not been downloaded", () => {
		mkdirSync(join(toolsDir, MASON_DIR, "taplo@0.8.0"), { recursive: true });
		mkdirSync(join(toolsDir, MASON_DIR, "gopls@1.0.0"), { recursive: true });
		pruneTools(toolsDir, [lockfile("new", {})], ["taplo"]);
		expect(folders(MASON_DIR)).toEqual(["taplo@0.8.0"]);
		expect(existsSync(join(toolsDir, MASON_REGISTRY_DIR))).toBe(false);
	});
});

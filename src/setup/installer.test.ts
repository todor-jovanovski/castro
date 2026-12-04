// The installer against small fake packages and fake Node and Neovim downloads, so every case runs in moments; the pi
// integration tests install the real package with the real runtimes.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type LockedTool, toolFolderName } from "../editor/tools/lockfile.ts";
import { checkHerdrPlugin } from "../herdr/plugin.ts";
import { type OpenSessionRecord, writeOpenSession } from "../sessions/open-sessions.ts";
import { type CastroPackage, readCastroPackage } from "./castro-package.ts";
import { type InstallLayout, installLayout, readCurrent, readPrevious, versionDir } from "./install-layout.ts";
import { unlessSwitching, withInstallLock } from "./install-lock.ts";
import { installVersion, rollback } from "./installer.ts";
import { PROCESS_TITLE } from "./running.ts";
import {
	currentPlatform,
	extractedFolder,
	NEOVIM,
	NODE,
	PLATFORMS,
	type Runtime,
	type RuntimePin,
} from "./runtimes.ts";

const NODE_VERSION = "24.16.0";
const FAKE_NEOVIM_STEP = `
const { mkdirSync, writeFileSync } = require("node:fs");
const step = JSON.parse(process.env.CASTRO_NEOVIM);
if (step.mode === "install-plugins") mkdirSync(process.env.XDG_DATA_HOME + "/nvim/site/pack/core/opt", { recursive: true });
writeFileSync(step.output, step.mode === "list-parsers" ? "[]" : "null");
`;
const NEOVIM_VERSION = "0.12.4";

let releases: string;
let root: string;
let home: string;
let layout: InstallLayout;
let mirror: string;
let pin: RuntimePin;
let neovim: { mirror: string; pin: RuntimePin };
let lines: string[];

const log = (line: string) => lines.push(line);
const entryDir = () => join(home, ".local", "bin");
const options = (extra: object = {}) => ({
	log,
	node: { mirror },
	neovim: { mirror: neovim.mirror },
	path: `${entryDir()}${delimiter}/usr/bin`,
	...extra,
});

beforeAll(() => {
	releases = realpathSync(mkdtempSync(join(tmpdir(), "castro-node-releases-")));
	({ mirror, pin } = fakeRelease(NODE, join(releases, "node"), NODE_VERSION));
	neovim = fakeRelease(NEOVIM, join(releases, "neovim"), NEOVIM_VERSION);
});

afterAll(() => rmSync(releases, { recursive: true, force: true }));

beforeEach(() => {
	// Short, since herdr's CLI fails outright when the socket in a home folder would pass macOS's 104 bytes.
	root = realpathSync(mkdtempSync("/tmp/castro-installer-"));
	home = join(root, "home");
	mkdirSync(home);
	layout = installLayout(home);
	lines = [];
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * A runtime's release laid out as its mirror would be, whose program answers --version as the real one does and runs
 * anything else on our Node.
 */
function fakeRelease(runtime: Runtime, dir: string, version: string): { mirror: string; pin: RuntimePin } {
	// Run headless, the fake Neovim takes the steps of installing plugins as Castro's configuration does: it installs
	// them into the data folder vim.pack uses, and lists no parsers to compile.
	const headless =
		runtime === NEOVIM
			? `if [ "$1" = --headless ]; then exec "${process.execPath}" -e '${FAKE_NEOVIM_STEP}'; fi\n`
			: "";
	const downloads = {} as RuntimePin["downloads"];
	for (const platform of PLATFORMS) {
		const file = runtime.file(version, platform);
		const name = extractedFolder(file);
		const build = join(dir, "build", platform, name);
		mkdirSync(join(build, "bin"), { recursive: true });
		writeFileSync(
			join(build, runtime.program),
			`#!/bin/sh\nif [ "$1" = --version ]; then echo "${runtime.versionLine(version)}"; exit 0; fi\n${headless}exec "${process.execPath}" "$@"\n`,
		);
		chmodSync(join(build, runtime.program), 0o755);
		mkdirSync(join(dir, `v${version}`), { recursive: true });
		const archive = join(dir, `v${version}`, file);
		const tar = spawnSync("/usr/bin/tar", ["-caf", archive, "-C", join(dir, "build", platform), name]);
		if (tar.status !== 0) throw new Error(`Could not make ${file}: ${tar.stderr}`);
		downloads[platform] = { file, sha256: createHash("sha256").update(readFileSync(archive)).digest("hex") };
	}
	return { mirror: pathToFileURL(dir).href, pin: { version, downloads } };
}

/**
 * A package with Castro's manifest whose castro.js reports its build, as the real one does, and a plugin lockfile
 * whose plugin folder is editorPlugins.
 */
function fakePackage(
	build: string,
	node: RuntimePin = pin,
	editorPlugins = "0123456789abcdef",
	tools: Record<string, LockedTool> = {},
	{
		herdrPlugin = true,
		writesKeys = false,
		currentStep = false,
	}: { herdrPlugin?: boolean; writesKeys?: boolean; currentStep?: boolean } = {},
): CastroPackage {
	const dir = join(root, "packages", build);
	mkdirSync(join(dir, "bin"), { recursive: true });
	if (herdrPlugin) {
		mkdirSync(join(dir, "herdr-plugin"), { recursive: true });
		writeFileSync(
			join(dir, "herdr-plugin", "herdr-plugin.toml"),
			`id = "castro"\nname = "Castro"\nversion = "${build}"\nmin_herdr_version = "0.9.4"\nplatforms = ["macos"]\n`,
		);
	}
	mkdirSync(join(dir, "nvim"), { recursive: true });
	writeFileSync(join(dir, "nvim", "nvim-pack-lock.json"), `{ "plugins": {} }\n`);
	const registry = { tag: "2026-01-01-test", url: "https://example.com/registry.json.zip", sha256: "0".repeat(64) };
	writeFileSync(
		join(dir, "nvim", "castro-tools-lock.json"),
		JSON.stringify({ registry, tools, parsers: {}, pluginFiles: {} }),
	);
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({
			name: "castro",
			version: "0.1.0",
			type: "module",
			castro: { build, node, neovim: neovim.pin, editorPlugins, writesKeys, currentStep },
		}),
	);
	writeFileSync(
		join(dir, "bin", "castro.js"),
		`import { readFileSync } from "node:fs";
const { castro } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (process.argv[2] === "__keys") console.log("wrote the keys of " + castro.build + " in " + process.env.HOME);
else if (process.argv[2] === "__current") console.log("became current: " + castro.build + " in " + process.env.HOME);
else console.log(process.argv[2] === "--version" ? "castro " + castro.build : "ran " + castro.build + " " + process.argv.slice(2).join(" "));
`,
	);
	return readCastroPackage(dir);
}

/** Runs castro as your shell would: by name, from the PATH. */
function runCastro(...args: string[]) {
	return spawnSync("castro", args, {
		encoding: "utf8",
		env: { HOME: home, PATH: `${entryDir()}${delimiter}/usr/bin${delimiter}/bin` },
	});
}

// Each install starts Node a few times and extracts a download, which a busy machine running the other test levels
// can slow past vitest's default of five seconds.
const SPAWNS = { timeout: 30_000 };

describe("installVersion", SPAWNS, () => {
	it("installs a build with its own Node and Neovim, puts castro on the PATH and runs it through the launcher", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());

		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
		expect(readPrevious(layout)).toBeUndefined();
		const nodeName = `${NODE_VERSION}-${currentPlatform()}`;
		expect(readlinkSync(join(versionDir(layout, "0.1.0+aaaaaaa"), "node"))).toBe(join("..", "..", "node", nodeName));
		const neovimName = `${NEOVIM_VERSION}-${currentPlatform()}`;
		expect(readlinkSync(join(versionDir(layout, "0.1.0+aaaaaaa"), "neovim"))).toBe(
			join("..", "..", "neovim", neovimName),
		);
		expect(readlinkSync(layout.entryPoint)).toBe(layout.launcher);
		expect(existsSync(join(layout.editorPluginsDir, "0123456789abcdef", "nvim", "site", "pack", "core", "opt"))).toBe(
			true,
		);
		expect(readdirSync(layout.root)).not.toContain("staging");

		const run = runCastro("--session", "/some/path with spaces");
		expect(run.stderr).toBe("");
		expect(run.stdout).toBe("ran 0.1.0+aaaaaaa --session /some/path with spaces\n");
		expect(lines).toContain("Castro 0.1.0+aaaaaaa is now the current version.");
	});

	it("keeps the version it replaced for castro rollback, and goes back and forth", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		expect(runCastro().stdout).toBe("ran 0.1.0+bbbbbbb \n");
		expect(lines).toContain(
			"Castro 0.1.0+bbbbbbb is now the current version; castro rollback returns to 0.1.0+aaaaaaa.",
		);

		await rollback(layout, options());
		expect(runCastro().stdout).toBe("ran 0.1.0+aaaaaaa \n");
		expect(readPrevious(layout)).toBe("0.1.0+bbbbbbb");
		await rollback(layout, options());
		expect(runCastro().stdout).toBe("ran 0.1.0+bbbbbbb \n");
	});

	it("has the version that becomes current write what changes with it, as far as that version knows how", async () => {
		const becameCurrent = (build: string) => `became current: ${build} in ${home}`;
		const wroteKeys = (build: string) => `wrote the keys of ${build} in ${home}`;
		const current = { writesKeys: true, currentStep: true };
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", pin, undefined, {}, current), options());
		expect(lines).toContain(becameCurrent("0.1.0+aaaaaaa"));
		lines = [];
		// From before the current step, it writes its keys alone.
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb", pin, undefined, {}, { writesKeys: true }), options());
		expect(lines).toContain(wroteKeys("0.1.0+bbbbbbb"));
		lines = [];
		// From before the keymap, nothing.
		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());
		expect(lines.filter((line) => line.startsWith("wrote the keys") || line.startsWith("became"))).toEqual([]);
		await rollback(layout, options());
		expect(lines).toContain(wroteKeys("0.1.0+bbbbbbb"));
	});

	it("says there is nothing to roll back to after the first install", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await expect(rollback(layout, options())).rejects.toThrow("no earlier version");
	});

	it("installs a build again only when forced, keeping the version to roll back to", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		writeFileSync(join(versionDir(layout, "0.1.0+bbbbbbb"), "marker"), "");

		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		expect(lines).toContain("Castro 0.1.0+bbbbbbb is already installed.");
		expect(existsSync(join(versionDir(layout, "0.1.0+bbbbbbb"), "marker"))).toBe(true);

		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options({ force: true }));
		expect(existsSync(join(versionDir(layout, "0.1.0+bbbbbbb"), "marker"))).toBe(false);
		expect(readPrevious(layout)).toBe("0.1.0+aaaaaaa");
	});

	it("installs a build again when its installed copy no longer starts", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		rmSync(join(versionDir(layout, "0.1.0+aaaaaaa"), "bin", "castro.js"));
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		expect(lines.some((line) => line.startsWith("The installed Castro 0.1.0+aaaaaaa does not start"))).toBe(true);
		expect(runCastro("--version").stdout).toBe("castro 0.1.0+aaaaaaa\n");
	});

	it("removes versions that are neither current nor the one to roll back to, and the Nodes nothing runs on", async () => {
		const older = fakeRelease(NODE, join(root, "older-release"), "24.15.0");
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", older.pin), options({ node: { mirror: older.mirror } }));
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());

		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+bbbbbbb", "0.1.0+ccccccc"]);
		expect(readdirSync(layout.nodeDir)).toEqual([`${NODE_VERSION}-${currentPlatform()}`]);
	});

	it("removes your pi package folders of the Node major versions no remaining version runs", async () => {
		const newer = fakeRelease(NODE, join(root, "newer-release"), "26.1.0");
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb", newer.pin), options({ node: { mirror: newer.mirror } }));
		const agentDir = join(home, ".castro", "agent");
		for (const folder of ["npm", "git", "npm-node26", "git-node26", "npm-node22", "sessions"]) {
			mkdirSync(join(agentDir, folder), { recursive: true });
		}

		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());
		expect(readdirSync(agentDir).sort()).toEqual(["git", "git-node26", "npm", "npm-node26", "sessions"]);
		await installVersion(layout, fakePackage("0.1.0+ddddddd"), options());
		expect(readdirSync(agentDir).sort()).toEqual(["git", "npm", "sessions"]);
	});

	it("keeps a version while an agent runs from it", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		const agent = spawn(process.execPath, ["-e", `process.title = "${PROCESS_TITLE}"; setInterval(() => {}, 1000)`]);
		try {
			await new Promise((resolve) => setTimeout(resolve, 300));
			mkdirSync(layout.runningDir, { recursive: true });
			writeFileSync(join(layout.runningDir, String(agent.pid)), "0.1.0+aaaaaaa\n");
			// A record left by an agent that is gone protects nothing.
			writeFileSync(join(layout.runningDir, "999999"), "0.1.0+bbbbbbb\n");

			await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
			await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());
			await installVersion(layout, fakePackage("0.1.0+ddddddd"), options());
			expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+aaaaaaa", "0.1.0+ccccccc", "0.1.0+ddddddd"]);
			expect(readdirSync(layout.runningDir)).toEqual([String(agent.pid)]);
		} finally {
			agent.kill();
		}
		await new Promise((resolve) => agent.once("exit", resolve));
		await installVersion(layout, fakePackage("0.1.0+eeeeeee"), options());
		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+ddddddd", "0.1.0+eeeeeee"]);
	});

	it("says how the open agents that run another version start on the one now current", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		const agents = [0, 1, 2].map(() =>
			spawn(process.execPath, ["-e", `process.title = "${PROCESS_TITLE}"; setInterval(() => {}, 1000)`]),
		);
		try {
			await new Promise((resolve) => setTimeout(resolve, 300));
			const [onA = 0, onB = 0, before = 0] = agents.map((agent) => agent.pid ?? 0);
			const agent = (pid: number, castro: string, restarts: boolean | undefined): OpenSessionRecord => ({
				pid,
				started: Date.now(),
				castro,
				restarts,
				socket: join(root, `session-${pid}.sock`),
				cwd: root,
				workspace: root,
				session: { id: `s${pid}` },
				state: "idle",
				since: Date.now(),
				updated: Date.now(),
			});
			writeOpenSession(agent(onA, "0.1.0+aaaaaaa", true), home);
			writeOpenSession(agent(onB, "0.1.0+bbbbbbb", true), home);
			writeOpenSession(agent(before, "0.0.9", undefined), home);
			// One left by an agent that is gone counts for nothing.
			writeOpenSession(agent(999999, "0.0.9", true), home);

			lines = [];
			await rollback(layout, options());
			expect(lines).toEqual([
				"Rolled back from Castro 0.1.0+bbbbbbb to 0.1.0+aaaaaaa; castro rollback returns to 0.1.0+bbbbbbb.",
				"An open agent still runs another version; /restart in it starts it on Castro 0.1.0+aaaaaaa.",
				"An open agent runs a version without /restart; quitting it and running castro starts it on Castro 0.1.0+aaaaaaa.",
			]);

			lines = [];
			await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());
			expect(lines.slice(-2)).toEqual([
				"2 open agents still run another version; /restart in each starts it on Castro 0.1.0+ccccccc.",
				"An open agent runs a version without /restart; quitting it and running castro starts it on Castro 0.1.0+ccccccc.",
			]);
		} finally {
			for (const agent of agents) agent.kill();
		}
	});

	it("refuses a Node download that does not match the pinned SHA-256, and installs nothing", async () => {
		const tampered: RuntimePin = structuredClone(pin);
		for (const platform of PLATFORMS) tampered.downloads[platform].sha256 = "0".repeat(64);
		await expect(installVersion(layout, fakePackage("0.1.0+aaaaaaa", tampered), options())).rejects.toThrow(
			/has SHA-256 [0-9a-f]{64}, not the 0{64} this Castro build pinned/,
		);
		expect(readCurrent(layout)).toBeUndefined();
		expect(existsSync(layout.nodeDir) ? readdirSync(layout.nodeDir) : []).toEqual([]);
		expect(existsSync(layout.versionsDir) ? readdirSync(layout.versionsDir) : []).toEqual([]);
	});

	it("refuses a Neovim download that does not match the pinned SHA-256, and installs nothing", async () => {
		const tampered: RuntimePin = structuredClone(neovim.pin);
		for (const platform of PLATFORMS) tampered.downloads[platform].sha256 = "0".repeat(64);
		const pkg = fakePackage("0.1.0+aaaaaaa");
		await expect(installVersion(layout, { ...pkg, neovim: tampered }, options())).rejects.toThrow(
			/nvim-macos-\S+ has SHA-256 [0-9a-f]{64}, not the 0{64} this Castro build pinned/,
		);
		expect(readCurrent(layout)).toBeUndefined();
		expect(existsSync(layout.neovimDir) ? readdirSync(layout.neovimDir) : []).toEqual([]);
	});

	it("removes the Neovims no remaining version runs", async () => {
		const older = fakeRelease(NEOVIM, join(root, "older-neovim"), "0.12.3");
		const pkg = fakePackage("0.1.0+aaaaaaa");
		await installVersion(layout, { ...pkg, neovim: older.pin }, options({ neovim: { mirror: older.mirror } }));
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		expect(readdirSync(layout.neovimDir).sort()).toEqual(
			[`0.12.3-${currentPlatform()}`, `${NEOVIM_VERSION}-${currentPlatform()}`].sort(),
		);
		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());
		expect(readdirSync(layout.neovimDir)).toEqual([`${NEOVIM_VERSION}-${currentPlatform()}`]);
	});

	it("installs a plugin folder once for every version with its lockfile, and removes those no version uses", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", pin, "aaaaaaaaaaaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb", pin, "bbbbbbbbbbbbbbbb"), options());
		writeFileSync(join(layout.editorPluginsDir, "bbbbbbbbbbbbbbbb", "marker"), "");
		await installVersion(layout, fakePackage("0.1.0+ccccccc", pin, "bbbbbbbbbbbbbbbb"), options());
		expect(existsSync(join(layout.editorPluginsDir, "bbbbbbbbbbbbbbbb", "marker"))).toBe(true);
		expect(readdirSync(layout.editorPluginsDir)).toEqual(["bbbbbbbbbbbbbbbb"]);
	});

	it("removes the tools no remaining version pins", async () => {
		const tool = (version: string): LockedTool => ({
			source: "npm",
			version,
			package: "tool",
			commands: {},
			packageLock: {},
		});
		const [first, second] = [tool("1.0.0"), tool("2.0.0")];
		// As editor servers install them, each when its version's first editor server needs it.
		const installTool = (tool: LockedTool) => mkdirSync(join(layout.toolsDir, toolFolderName("tool", tool)));
		mkdirSync(join(layout.toolsDir, ".staging-x"), { recursive: true });
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", pin, "0123456789abcdef", { tool: first }), options());
		installTool(first);
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb", pin, "0123456789abcdef", { tool: second }), options());
		installTool(second);
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb", pin, "0123456789abcdef", { tool: second }), options());
		expect(readdirSync(layout.toolsDir).sort()).toEqual(
			[".staging-x", toolFolderName("tool", first), toolFolderName("tool", second)].sort(),
		);
		await installVersion(layout, fakePackage("0.1.0+ccccccc", pin, "0123456789abcdef", { tool: second }), options());
		expect(readdirSync(layout.toolsDir).sort()).toEqual([".staging-x", toolFolderName("tool", second)].sort());
	});

	it("installs an installed version's plugins again when its plugin folder is gone", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		rmSync(layout.editorPluginsDir, { recursive: true });
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		expect(readdirSync(layout.editorPluginsDir)).toEqual(["0123456789abcdef"]);
	});

	it("does not make a build current if its plugins do not install", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		const broken = fakePackage("0.1.0+bbbbbbb", pin, "bbbbbbbbbbbbbbbb");
		rmSync(join(broken.dir, "nvim", "nvim-pack-lock.json"));
		await expect(installVersion(layout, broken, options())).rejects.toThrow("nvim-pack-lock.json");
		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
		expect(readdirSync(layout.versionsDir)).toEqual(["0.1.0+aaaaaaa"]);
	});

	it("does not make a build current if it does not start", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		const broken = fakePackage("0.1.0+bbbbbbb");
		writeFileSync(join(broken.dir, "bin", "castro.js"), "process.exit(3);\n");
		await expect(installVersion(layout, broken, options())).rejects.toThrow("Castro 0.1.0+bbbbbbb does not start");
		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
		expect(readdirSync(layout.versionsDir)).toEqual(["0.1.0+aaaaaaa"]);
	});

	it("lets one update run at a time", async () => {
		let finish = () => {};
		let holding = () => {};
		const held = new Promise<void>((resolve) => (holding = resolve));
		const running = withInstallLock(layout, undefined, async () => {
			holding();
			await new Promise<void>((resolve) => (finish = resolve));
		});
		await held;
		await expect(installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options({ lockWaitMs: 500 }))).rejects.toThrow(
			"Another castro update or castro rollback is running",
		);
		expect(await unlessSwitching(layout, async () => "checked", 500)).toBeUndefined();
		finish();
		await running;
		expect(readCurrent(layout)).toBeUndefined();
	});

	it("waits for a check that holds the install lock for a moment", async () => {
		mkdirSync(layout.root, { recursive: true });
		let holding = () => {};
		const held = new Promise<void>((resolve) => (holding = resolve));
		const check = unlessSwitching(layout, async () => {
			holding();
			await new Promise((resolve) => setTimeout(resolve, 500));
			return "checked";
		});
		await held;
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		expect(await check).toBe("checked");
		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
	});

	it("leaves a castro on the PATH that is not Castro's, and says how to reach the launcher", async () => {
		mkdirSync(entryDir(), { recursive: true });
		writeFileSync(layout.entryPoint, "#!/bin/sh\necho mine\n");
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		expect(readFileSync(layout.entryPoint, "utf8")).toBe("#!/bin/sh\necho mine\n");
		expect(lines).toContain(
			`${layout.entryPoint} is not Castro's, so it was left as it is; Castro's launcher is ${layout.launcher}.`,
		);
	});

	it("says last when the link's folder is not on the PATH, or another castro comes first", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options({ path: "/usr/bin" }));
		expect(lines.at(-1)).toBe(`Add ${entryDir()} to your PATH to run castro: export PATH="${entryDir()}:$PATH"`);

		const other = join(root, "other-bin");
		mkdirSync(other);
		writeFileSync(join(other, "castro"), "");
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options({ path: `${other}${delimiter}${entryDir()}` }));
		expect(lines).toContain(
			`${join(other, "castro")} comes before ${layout.entryPoint} on your PATH, so castro runs it.`,
		);
	});

	it("keeps the link working when it was made by an earlier install", async () => {
		mkdirSync(entryDir(), { recursive: true });
		symlinkSync(layout.launcher, layout.entryPoint);
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		expect(runCastro("--version").stdout).toBe("castro 0.1.0+aaaaaaa\n");
	});
});

describe("the herdr plugin", SPAWNS, () => {
	// herdr's CLI links and lists plugins in the home folder's registry even while no herdr server runs.
	const herdr = () => ({ bin: "herdr", env: { HOME: home, PATH: process.env.PATH } });
	const herdrRun = (...args: string[]) => spawnSync("herdr", args, { encoding: "utf8", env: herdr().env });
	const registered = () => {
		const list = herdrRun("plugin", "list", "--plugin", "castro", "--json");
		const [plugin] = (JSON.parse(list.stdout) as { result: { plugins: { manifest_path: string; enabled: boolean }[] } })
			.result.plugins;
		return plugin && { manifest: plugin.manifest_path, enabled: plugin.enabled };
	};
	const manifestOf = (build: string) =>
		realpathSync(join(versionDir(layout, build), "herdr-plugin", "herdr-plugin.toml"));

	/** A herdr server for the home folder, which unlinking a plugin needs. */
	async function withHerdrServer(run: () => Promise<void>): Promise<void> {
		const config = join(home, ".config", "herdr");
		mkdirSync(config, { recursive: true });
		writeFileSync(
			join(config, "config.toml"),
			"onboarding = false\n\n[update]\nversion_check = false\nmanifest_check = false\n",
		);
		const server = spawn("herdr", ["server"], { env: herdr().env, stdio: "ignore" });
		try {
			const deadline = Date.now() + 10_000;
			while (herdrRun("workspace", "list").status !== 0) {
				if (Date.now() > deadline) throw new Error("herdr's server did not start");
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			await run();
		} finally {
			herdrRun("server", "stop");
			await new Promise((resolve) => (server.exitCode === null ? server.once("exit", resolve) : resolve(null)));
		}
	}

	it("is linked from each version that becomes current, and stays disabled once you disable it", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options({ herdr: herdr() }));
		expect(registered()).toEqual({ manifest: manifestOf("0.1.0+aaaaaaa"), enabled: true });
		expect(lines).toContain("herdr has no plugin of Castro's registered; linked it from Castro 0.1.0+aaaaaaa.");

		// As herdr plugin disable does, which needs a running herdr.
		herdrRun("plugin", "link", manifestOf("0.1.0+aaaaaaa"), "--disabled");
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options({ herdr: herdr() }));
		expect(registered()).toEqual({ manifest: manifestOf("0.1.0+bbbbbbb"), enabled: false });

		await rollback(layout, options({ herdr: herdr() }));
		expect(registered()).toEqual({ manifest: manifestOf("0.1.0+aaaaaaa"), enabled: false });
		expect(lines).toContain(
			"herdr has the plugin registered from Castro 0.1.0+bbbbbbb, not Castro 0.1.0+aaaaaaa; linked it from Castro 0.1.0+aaaaaaa, disabled as you left it.",
		);
	});

	it("is unlinked on a rollback to a version without one, once herdr runs", async () => {
		const withoutPlugin = fakePackage("0.1.0+aaaaaaa", pin, undefined, {}, { herdrPlugin: false });
		await installVersion(layout, withoutPlugin, options({ herdr: herdr() }));
		expect(registered()).toBeUndefined();
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options({ herdr: herdr() }));
		expect(registered()?.manifest).toBe(manifestOf("0.1.0+bbbbbbb"));

		await rollback(layout, options({ herdr: herdr() }));
		const problem =
			"Castro 0.1.0+aaaaaaa has no herdr plugin, but herdr has the plugin registered from Castro 0.1.0+bbbbbbb";
		expect(lines).toContain(
			`${problem}, and fixing it failed: herdr unlinks a plugin only while it runs, so the plugin unlinks itself when herdr starts`,
		);
		await withHerdrServer(async () => {
			expect((await checkHerdrPlugin(layout, herdr())).message).toBe(`${problem}; unlinked it.`);
		});
		expect(registered()).toBeUndefined();
	});

	it("keeps the version herdr has the plugin of registered, which runs its scripts", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options({ herdr: herdr() }));
		// A herdr that lists plugins but fails to link them, so the plugin stays registered from the first version.
		const failing = join(root, "failing-herdr");
		writeFileSync(
			failing,
			`#!/bin/sh\nif [ "$2" = link ]; then echo '{"error":{"code":"x","message":"no link today"}}' >&2; exit 1; fi\nexec herdr "$@"\n`,
		);
		chmodSync(failing, 0o755);
		const failingHerdr = { bin: failing, env: herdr().env };
		for (const build of ["0.1.0+bbbbbbb", "0.1.0+ccccccc", "0.1.0+ddddddd"]) {
			await installVersion(layout, fakePackage(build), options({ herdr: failingHerdr }));
		}
		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+aaaaaaa", "0.1.0+ccccccc", "0.1.0+ddddddd"]);
		expect(lines).toContain(
			"herdr has the plugin registered from Castro 0.1.0+aaaaaaa, not Castro 0.1.0+ddddddd, and fixing it failed: no link today",
		);

		await installVersion(layout, fakePackage("0.1.0+eeeeeee"), options({ herdr: herdr() }));
		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+ddddddd", "0.1.0+eeeeeee"]);
	});

	it("is not registered without herdr", async () => {
		await installVersion(
			layout,
			fakePackage("0.1.0+aaaaaaa"),
			options({ herdr: { bin: join(root, "no-herdr"), env: herdr().env } }),
		);
		expect(registered()).toBeUndefined();
		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
	});
});

describe("the launcher", SPAWNS, () => {
	it("runs the previous version when the current one is incomplete, and says so", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		rmSync(join(versionDir(layout, "0.1.0+bbbbbbb"), "bin", "castro.js"));

		const run = runCastro("rollback");
		expect(run.stdout).toBe("ran 0.1.0+aaaaaaa rollback\n");
		expect(run.stderr).toContain("so this runs 0.1.0+aaaaaaa; castro rollback makes that current");
	});

	it("refuses a current file that names no valid version", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		writeFileSync(layout.currentFile, "../../etc\n");
		rmSync(layout.previousFile, { force: true });
		const run = runCastro();
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("no complete version is installed");
	});
});

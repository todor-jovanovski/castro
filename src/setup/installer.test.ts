// The installer against small fake packages and fake runtimes' downloads, so every case runs in moments; the package
// tests install the real package with the real runtimes.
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
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startTitledAsCastro } from "../../test/support/processes.ts";
import { type OpenSessionRecord, writeOpenSession } from "../sessions/open-sessions.ts";
import { type CastroPackage, readCastroPackage } from "./castro-package.ts";
import {
	type InstallLayout,
	installLayout,
	readCurrent,
	readPrevious,
	runtimeDir,
	versionDir,
} from "./install-layout.ts";
import { withInstallLock } from "./install-lock.ts";
import { installVersion, rollback } from "./installer.ts";
import {
	currentPlatform,
	extractedFolder,
	FD,
	NODE,
	PLATFORMS,
	RIPGREP,
	type Runtime,
	type RuntimePin,
} from "./runtimes.ts";

const NODE_VERSION = "24.16.0";

let releases: string;
let root: string;
let home: string;
let layout: InstallLayout;
/** The pin and the mirror of each runtime the packages run. */
let runtimes: Record<Runtime["dir"], { mirror: string; pin: RuntimePin }>;
let lines: string[];

const log = (line: string) => lines.push(line);
const entryDir = () => join(home, ".local", "bin");
const options = (extra: object = {}, nodeMirror = runtimes.node.mirror) => ({
	log,
	runtimes: {
		node: { mirror: nodeMirror },
		ripgrep: { mirror: runtimes.ripgrep.mirror },
		fd: { mirror: runtimes.fd.mirror },
	},
	path: `${entryDir()}${delimiter}/usr/bin`,
	...extra,
});

beforeAll(() => {
	releases = realpathSync(mkdtempSync(join(tmpdir(), "castro-runtime-releases-")));
	runtimes = {
		node: fakeRelease(NODE, join(releases, "node"), NODE_VERSION),
		ripgrep: fakeRelease(RIPGREP, join(releases, "ripgrep"), "16.0.0"),
		fd: fakeRelease(FD, join(releases, "fd"), "10.5.2"),
	};
});

afterAll(() => rmSync(releases, { recursive: true, force: true }));

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-installer-")));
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
	const downloads = {} as RuntimePin["downloads"];
	for (const platform of PLATFORMS) {
		const file = runtime.file(version, platform);
		const name = extractedFolder(file);
		const build = join(dir, "build", platform, name);
		mkdirSync(dirname(join(build, runtime.program)), { recursive: true });
		writeFileSync(
			join(build, runtime.program),
			`#!/bin/sh\nif [ "$1" = --version ]; then echo "${runtime.versionLine(version)}"; exit 0; fi\nexec "${process.execPath}" "$@"\n`,
		);
		chmodSync(join(build, runtime.program), 0o755);
		mkdirSync(join(dir, runtime.tag(version)), { recursive: true });
		const archive = join(dir, runtime.tag(version), file);
		const tar = spawnSync("/usr/bin/tar", ["-caf", archive, "-C", join(dir, "build", platform), name]);
		if (tar.status !== 0) throw new Error(`Could not make ${file}: ${tar.stderr}`);
		downloads[platform] = { file, sha256: createHash("sha256").update(readFileSync(archive)).digest("hex") };
	}
	return { mirror: pathToFileURL(dir).href, pin: { version, downloads } };
}

/** A package with Castro's manifest whose castro.js reports its build, as the real one does. */
function fakePackage(build: string, node: RuntimePin = runtimes.node.pin, currentStep = false): CastroPackage {
	const dir = join(root, "packages", build);
	mkdirSync(join(dir, "bin"), { recursive: true });
	const pins = { node, ripgrep: runtimes.ripgrep.pin, fd: runtimes.fd.pin };
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ name: "castro", version: "0.1.0", type: "module", castro: { build, ...pins, currentStep } }),
	);
	writeFileSync(
		join(dir, "bin", "castro.js"),
		`import { readFileSync } from "node:fs";
const { castro } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (process.argv[2] === "__current") console.log("became current: " + castro.build + " in " + process.env.HOME);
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
	it("installs a build with its own Node, ripgrep and fd, and puts castro on the PATH, run by the launcher", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());

		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
		expect(readPrevious(layout)).toBeUndefined();
		for (const [name, { pin }] of Object.entries(runtimes)) {
			expect(readlinkSync(join(versionDir(layout, "0.1.0+aaaaaaa"), name))).toBe(
				join("..", "..", name, `${pin.version}-${currentPlatform()}`),
			);
		}
		expect(readlinkSync(layout.entryPoint)).toBe(layout.launcher);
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

	it("has the version that becomes current set up what changes with it, if it knows how", async () => {
		const became = () => lines.filter((line) => line.startsWith("became current"));
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", undefined, true), options());
		expect(became()).toEqual([`became current: 0.1.0+aaaaaaa in ${home}`]);
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		expect(became()).toHaveLength(1);
		await rollback(layout, options());
		expect(became()).toHaveLength(2);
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
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", older.pin), options({}, older.mirror));
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());

		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+bbbbbbb", "0.1.0+ccccccc"]);
		expect(readdirSync(runtimeDir(layout, NODE))).toEqual([`${NODE_VERSION}-${currentPlatform()}`]);
	});

	it("removes your pi package folders of the Node major versions no remaining version runs", async () => {
		const newer = fakeRelease(NODE, join(root, "newer-release"), "26.1.0");
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb", newer.pin), options({}, newer.mirror));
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
		const agent = await startTitledAsCastro();
		try {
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
		const agents = await Promise.all([0, 1, 2].map(() => startTitledAsCastro()));
		try {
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
		const tampered: RuntimePin = structuredClone(runtimes.node.pin);
		for (const platform of PLATFORMS) tampered.downloads[platform].sha256 = "0".repeat(64);
		await expect(installVersion(layout, fakePackage("0.1.0+aaaaaaa", tampered), options())).rejects.toThrow(
			/has SHA-256 [0-9a-f]{64}, not the 0{64} this Castro build pinned/,
		);
		expect(readCurrent(layout)).toBeUndefined();
		expect(readdirSync(layout.root)).not.toContain("node");
		expect(existsSync(layout.versionsDir) ? readdirSync(layout.versionsDir) : []).toEqual([]);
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
		finish();
		await running;
		expect(readCurrent(layout)).toBeUndefined();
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

describe("updating from a version that brought its own editor", SPAWNS, () => {
	/** As castro update left one of up to 0.9: linked to a Neovim, beside what only such versions use. */
	function installedEarlier(build: string): void {
		const dir = versionDir(layout, build);
		mkdirSync(join(dir, "bin"), { recursive: true });
		writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "castro", castro: { build } }));
		writeFileSync(join(dir, "bin", "castro.js"), `console.log("castro ${build}");\n`);
		const node = join(layout.root, "node", `${NODE_VERSION}-${currentPlatform()}`);
		mkdirSync(join(node, "bin"), { recursive: true });
		symlinkSync(process.execPath, join(node, "bin", "node"));
		symlinkSync(join("..", "..", "node", `${NODE_VERSION}-${currentPlatform()}`), join(dir, "node"));
		mkdirSync(join(layout.root, "neovim", "0.13.0"), { recursive: true });
		symlinkSync(join("..", "..", "neovim", "0.13.0"), join(dir, "neovim"));
		writeFileSync(layout.currentFile, `${build}\n`);
		const castro = join(home, ".castro");
		const shop = join(castro, "projects", "shop-3f9a1c2e");
		for (const kept of [
			join(castro, "tools"),
			join(castro, "set-aside", "1f"),
			join(shop, "browser"),
			join(shop, "tasks"),
		]) {
			mkdirSync(kept, { recursive: true });
		}
		writeFileSync(join(castro, "keymap.toml"), "");
	}

	it("keeps what that version uses for castro rollback, and removes it with it, but your unsaved changes", async () => {
		const neovim = join(layout.root, "neovim");
		installedEarlier("0.9.1");
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());
		await rollback(layout, options());
		expect(readCurrent(layout)).toBe("0.9.1");
		expect(existsSync(neovim)).toBe(true);
		await rollback(layout, options());

		// A language server that Casterm runs from there holds all of it until the next switch.
		const program = join(home, ".castro", "tools", "server");
		writeFileSync(program, "#!/bin/sh\necho started\nread line\n", { mode: 0o755 });
		const server = spawn(program, { stdio: ["pipe", "pipe", "inherit"] });
		await new Promise((resolve) => server.stdout.once("data", resolve));
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+aaaaaaa", "0.1.0+bbbbbbb"]);
		expect(existsSync(neovim)).toBe(true);
		server.stdin.end();
		await new Promise((resolve) => server.once("exit", resolve));

		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());
		expect(existsSync(neovim)).toBe(false);
		expect(readdirSync(join(home, ".castro")).sort()).toEqual(["install", "projects", "set-aside"]);
		expect(readdirSync(join(home, ".castro", "projects", "shop-3f9a1c2e"))).toEqual(["tasks"]);
		expect(lines).toContainEqual(
			expect.stringMatching(/^Removed what only earlier versions of Castro used: .* stay in \S+\/set-aside\.$/),
		);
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

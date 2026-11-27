// The installer against small fake packages and a fake Node download, so every case runs in moments; the pi
// integration tests install the real package on the real Node.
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
import { type CastroPackage, NODE_PLATFORMS, type NodePin, readCastroPackage } from "./castro-package.ts";
import { type InstallLayout, installLayout, versionDir } from "./install-layout.ts";
import { installVersion, readCurrent, readPrevious, rollback } from "./installer.ts";
import { currentNodePlatform } from "./node-runtime.ts";
import { PROCESS_TITLE } from "./running.ts";

const NODE_VERSION = "24.16.0";

let releases: string;
let root: string;
let home: string;
let layout: InstallLayout;
let mirror: string;
let pin: NodePin;
let lines: string[];

const log = (line: string) => lines.push(line);
const entryDir = () => join(home, ".local", "bin");
const options = (extra: object = {}) => ({
	log,
	node: { mirror },
	path: `${entryDir()}${delimiter}/usr/bin`,
	...extra,
});

beforeAll(() => {
	releases = realpathSync(mkdtempSync(join(tmpdir(), "castro-node-releases-")));
	({ mirror, pin } = fakeNodeRelease(join(releases, "current")));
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

/** A Node release laid out like nodejs.org/dist, whose node answers --version as Node would and runs the rest on ours. */
function fakeNodeRelease(dir: string, version = NODE_VERSION): { mirror: string; pin: NodePin } {
	const downloads = {} as NodePin["downloads"];
	for (const platform of NODE_PLATFORMS) {
		const name = `node-v${version}-${platform}`;
		const build = join(dir, "build", name);
		mkdirSync(join(build, "bin"), { recursive: true });
		writeFileSync(
			join(build, "bin", "node"),
			`#!/bin/sh\nif [ "$1" = --version ]; then echo v${version}; exit 0; fi\nexec "${process.execPath}" "$@"\n`,
		);
		chmodSync(join(build, "bin", "node"), 0o755);
		mkdirSync(join(dir, `v${version}`), { recursive: true });
		const file = `${name}.tar.xz`;
		const archive = join(dir, `v${version}`, file);
		const tar = spawnSync("/usr/bin/tar", ["-cJf", archive, "-C", join(dir, "build"), name]);
		if (tar.status !== 0) throw new Error(`Could not make ${file}: ${tar.stderr}`);
		downloads[platform] = { file, sha256: createHash("sha256").update(readFileSync(archive)).digest("hex") };
	}
	return { mirror: pathToFileURL(dir).href, pin: { version, downloads } };
}

/** A package with Castro's manifest whose castro.js reports its build, as the real one does. */
function fakePackage(build: string, node: NodePin = pin): CastroPackage {
	const dir = join(root, "packages", build);
	mkdirSync(join(dir, "bin"), { recursive: true });
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ name: "castro", version: "0.1.0", type: "module", castro: { build, node } }),
	);
	writeFileSync(
		join(dir, "bin", "castro.js"),
		`import { readFileSync } from "node:fs";
const { castro } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
console.log(process.argv[2] === "--version" ? "castro " + castro.build : "ran " + castro.build + " " + process.argv.slice(2).join(" "));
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
	it("installs a build with its own Node, puts castro on the PATH and runs it through the launcher", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options());

		expect(readCurrent(layout)).toBe("0.1.0+aaaaaaa");
		expect(readPrevious(layout)).toBeUndefined();
		const nodeName = `${NODE_VERSION}-${currentNodePlatform()}`;
		expect(readlinkSync(join(versionDir(layout, "0.1.0+aaaaaaa"), "node"))).toBe(join("..", "..", "node", nodeName));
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
		const older = fakeNodeRelease(join(root, "older-release"), "24.15.0");
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa", older.pin), options({ node: { mirror: older.mirror } }));
		await installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options());
		await installVersion(layout, fakePackage("0.1.0+ccccccc"), options());

		expect(readdirSync(layout.versionsDir).sort()).toEqual(["0.1.0+bbbbbbb", "0.1.0+ccccccc"]);
		expect(readdirSync(layout.nodeDir)).toEqual([`${NODE_VERSION}-${currentNodePlatform()}`]);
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

	it("refuses a Node download that does not match the pinned SHA-256, and installs nothing", async () => {
		const tampered: NodePin = structuredClone(pin);
		for (const platform of NODE_PLATFORMS) tampered.downloads[platform].sha256 = "0".repeat(64);
		await expect(installVersion(layout, fakePackage("0.1.0+aaaaaaa", tampered), options())).rejects.toThrow(
			/has SHA-256 [0-9a-f]{64}, not the 0{64} this Castro build pinned/,
		);
		expect(readCurrent(layout)).toBeUndefined();
		expect(existsSync(layout.nodeDir) ? readdirSync(layout.nodeDir) : []).toEqual([]);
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
		const updates = [
			installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options()),
			installVersion(layout, fakePackage("0.1.0+bbbbbbb"), options()),
		];
		const results = await Promise.allSettled(updates);
		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(results.find((result) => result.status === "rejected")?.reason.message).toMatch(
			"Another castro update or castro rollback is running",
		);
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

	it("says when the link's folder is not on the PATH, or another castro comes first", async () => {
		await installVersion(layout, fakePackage("0.1.0+aaaaaaa"), options({ path: "/usr/bin" }));
		expect(lines).toContain(`Add ${entryDir()} to your PATH to run castro: export PATH="${entryDir()}:$PATH"`);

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

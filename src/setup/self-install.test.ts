// A package installing itself with its own installer (ADR-0026), with a stand-in installer that records how it was run,
// on this test's Node.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { thisPackageDir } from "./castro-package.ts";
import { currentPlatform, NODE } from "./runtimes.ts";
import {
	type Installable,
	type InstallItselfOptions,
	installItself,
	isThisPackage,
	readInstallable,
} from "./self-install.ts";

const platform = currentPlatform();
const nodeFile = NODE.file("1.2.3", platform);

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-self-install-test-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * A package whose installer records its arguments and its Node mirror, and exits as EXIT says. The record is there only
 * once it is whole, as a test may stop the installer as soon as it is.
 */
function fakePackage(castro: Record<string, unknown>, sha256 = "0".repeat(64)): string {
	const dir = join(root, "package", "castro");
	mkdirSync(join(dir, "bin"), { recursive: true });
	writeFileSync(
		join(dir, "bin", "castro.js"),
		`const { renameSync, writeFileSync } = require("node:fs");
const { RECORD, CASTRO_NODE_MIRROR: mirror = null } = process.env;
writeFileSync(RECORD + ".part", JSON.stringify({ args: process.argv.slice(2), mirror }));
renameSync(RECORD + ".part", RECORD);
if (process.env.WAIT) setInterval(() => {}, 1000);
else process.exit(Number(process.env.EXIT ?? 0));
`,
	);
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({
			name: "castro",
			castro: {
				build: "9.9.9",
				node: { version: "1.2.3", downloads: { [platform]: { file: nodeFile, sha256 } } },
				...castro,
			},
		}),
	);
	return dir;
}

/** A mirror with a Node 1.2.3 for this Mac, which runs this test's Node, and the SHA-256 of its download. */
function nodeMirror(): { mirror: string; sha256: string } {
	const folder = join(root, "build", nodeFile.replace(/\.tar\.xz$/, ""), "bin");
	mkdirSync(folder, { recursive: true });
	writeFileSync(
		join(folder, "node"),
		`#!/bin/sh\n[ "$1" = --version ] && { echo v1.2.3; exit 0; }\nexec '${process.execPath}' "$@"\n`,
	);
	chmodSync(join(folder, "node"), 0o755);
	const archive = join(root, "mirror", "v1.2.3", nodeFile);
	mkdirSync(join(root, "mirror", "v1.2.3"), { recursive: true });
	const tar = spawnSync("/usr/bin/tar", [
		"-cJf",
		archive,
		"-C",
		join(root, "build"),
		nodeFile.replace(/\.tar\.xz$/, ""),
	]);
	expect(tar.status, tar.stderr?.toString()).toBe(0);
	return {
		mirror: pathToFileURL(join(root, "mirror")).href,
		sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
	};
}

/** Has a package install itself, and once its installer runs, has castro update be stopped as kill would stop it. */
async function installAndStop(pkg: Installable, options: InstallItselfOptions): Promise<void> {
	const recorded = join(root, "record.json");
	rmSync(recorded, { force: true });
	const installing = installItself(pkg, options);
	while (!existsSync(recorded)) await new Promise((resolve) => setTimeout(resolve, 20));
	// Only to the listeners castro update has for it, which is all a real SIGTERM would reach while they are there.
	process.emit("SIGTERM", "SIGTERM");
	return installing;
}

function record(): { args: string[]; mirror: string | null } {
	return JSON.parse(readFileSync(join(root, "record.json"), "utf8"));
}

describe("a package to install itself", () => {
	it("needs only its build, its Node for this Mac and its bin/castro.js, whatever else a newer one changed", () => {
		const dir = fakePackage({ neovim: "something newer", editorPlugins: undefined, future: { anything: true } });
		expect(readInstallable(dir)).toEqual({
			dir,
			build: "9.9.9",
			node: { version: "1.2.3", platform, file: nodeFile, sha256: "0".repeat(64) },
		});
	});

	it("is refused without a build, a Node for this Mac or its installer", () => {
		expect(() => readInstallable(fakePackage({ build: "not a build!" }))).toThrow("has no valid castro.build");
		expect(() => readInstallable(fakePackage({ node: { version: "1.2.3", downloads: {} } }))).toThrow(
			`names no Node for ${platform} in castro.node`,
		);
		const dir = fakePackage({});
		rmSync(join(dir, "bin", "castro.js"));
		expect(() => readInstallable(dir)).toThrow("has no bin/castro.js");
		expect(() => readInstallable(root)).toThrow(`${root} is not a Castro package`);
	});

	it("is another package than the one running, which installs itself", () => {
		expect(isThisPackage(thisPackageDir())).toBe(true);
		expect(isThisPackage(fakePackage({}))).toBe(false);
	});
});

describe("installing itself", () => {
	const env = (more: Record<string, string> = {}) => ({
		PATH: process.env.PATH,
		RECORD: join(root, "record.json"),
		...more,
	});

	it("runs the package's own installer for its own folder, on its Node installed already", async () => {
		const dir = fakePackage({});
		const nodeDir = join(root, "node");
		mkdirSync(join(nodeDir, `1.2.3-${platform}`, "bin"), { recursive: true });
		symlinkSync(process.execPath, join(nodeDir, `1.2.3-${platform}`, "bin", "node"));
		const lines: string[] = [];
		await installItself(readInstallable(dir), { force: true, nodeDir, log: (line) => lines.push(line), env: env() });
		expect(record()).toEqual({ args: ["update", "--self", "--from", dir, "--force"], mirror: null });
		expect(lines).toEqual([]);
	});

	it("downloads its Node once, into a folder the installer installs it from and that goes afterwards", async () => {
		const { mirror, sha256 } = nodeMirror();
		const dir = fakePackage({}, sha256);
		const lines: string[] = [];
		await installItself(readInstallable(dir), {
			force: false,
			nodeDir: join(root, "no-node"),
			log: (line) => lines.push(line),
			env: env({ CASTRO_NODE_MIRROR: mirror }),
		});
		const { args, mirror: given } = record();
		expect(args).toEqual(["update", "--self", "--from", dir]);
		expect(lines).toEqual([
			`Installing Node 1.2.3 for ${platform} from ${fileURLToPath(`${mirror}/v1.2.3/${nodeFile}`)}`,
		]);
		expect(given).toMatch(/^file:\/\/.*\/castro-self-install-[^/]+\/mirror$/);
		expect(existsSync(fileURLToPath(given ?? ""))).toBe(false);
	});

	it("fails as the installer fails, which says why itself", async () => {
		const { mirror, sha256 } = nodeMirror();
		const pkg = readInstallable(fakePackage({}, sha256));
		const options = { force: false, nodeDir: join(root, "no-node"), log: () => {} };
		await expect(
			installItself(pkg, { ...options, env: env({ CASTRO_NODE_MIRROR: mirror, EXIT: "3" }) }),
		).rejects.toThrow("Castro 9.9.9's installer exited with 3; what it printed above says why");
		// Stopping castro update stops the installer, and castro update removes the Node it downloaded for it.
		const stopping = installAndStop(pkg, { ...options, env: env({ CASTRO_NODE_MIRROR: mirror, WAIT: "1" }) });
		await expect(stopping).rejects.toThrow("Castro 9.9.9's installer was stopped by SIGTERM");
		expect(existsSync(fileURLToPath(record().mirror ?? ""))).toBe(false);
		// A Node whose download is not the one the package names never runs.
		const tampered = readInstallable(fakePackage({}, "1".repeat(64)));
		await expect(installItself(tampered, { ...options, env: env({ CASTRO_NODE_MIRROR: mirror }) })).rejects.toThrow(
			`not the ${"1".repeat(64)} this Castro build pinned`,
		);
	});
});

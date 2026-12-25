// install.sh, which every release carries, run from scratch on a Mac without Castro, as curl ... | sh runs it
// (ADR-0021): it downloads the release's package and Castro's Node, checks both, and installs Castro.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, inject } from "vitest";
import { installScript } from "../../build/install-script.ts";
import { packRelease } from "../../build/release-pack.ts";
import { readCastroPackage } from "../../src/setup/castro-package.ts";
import { test } from "../pi/fixtures.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";

const castroPackage = inject("castroPackage");
const pkg = readCastroPackage(castroPackage);

/** A release of the built package in the sandbox, and its install.sh, with the package's hash as given. */
function release(sandbox: CastroSandbox, sha256?: string): string {
	const packageFile = join(sandbox.root, `castro-${pkg.version}.tar.gz`);
	const packageSha256 = packRelease(castroPackage, packageFile);
	const script = join(sandbox.root, "install.sh");
	writeFileSync(
		script,
		installScript({
			version: pkg.version,
			releaseUrl: "https://github.com/todor-jovanovski/castro/releases/tag/test",
			packageUrl: pathToFileURL(packageFile).href,
			packageSha256: sha256 ?? packageSha256,
			node: pkg.node,
		}),
	);
	return script;
}

/** Runs install.sh as curl ... | sh does, with the PATH a fresh Mac's shell has. */
function runInstallScript(sandbox: CastroSandbox, script: string) {
	return spawnSync("/bin/sh", [], {
		input: readFileSync(script),
		cwd: sandbox.cwd,
		encoding: "utf8",
		timeout: 200_000,
		env: {
			HOME: sandbox.home,
			TMPDIR: sandbox.env.TMPDIR,
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			LANG: "en_US.UTF-8",
			CASTRO_NODE_MIRROR: inject("nodeMirror"),
			CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
		},
	});
}

describe("install.sh", { timeout: 240_000 }, () => {
	test("installs the release and Castro's Node on a Mac without Castro", async ({ sandbox }) => {
		await seedEditorPlugins(sandbox.home, castroPackage);
		const installed = runInstallScript(sandbox, release(sandbox));
		expect(installed.status, installed.stderr).toBe(0);
		expect(installed.stdout).toContain(`Castro ${pkg.build} is now the current version.`);
		// Castro's installer takes the Node install.sh downloaded, rather than download it again.
		expect(installed.stdout).toMatch(
			new RegExp(`^Installing Node ${pkg.node.version} for darwin-\\w+ from /\\S+/node-mirror/`, "m"),
		);
		// What castro needs to run from this PATH ends what it says, right before it says it is installed.
		const entryDir = join(sandbox.home, ".local", "bin");
		expect(installed.stdout.trim().split("\n").slice(-2)).toEqual([
			`Add ${entryDir} to your PATH to run castro: export PATH="${entryDir}:$PATH"`,
			`Castro ${pkg.version} is installed. Run castro in a terminal, best inside herdr: https://herdr.dev`,
		]);

		const castro = join(sandbox.home, ".local", "bin", "castro");
		const version = spawnSync(castro, ["--version"], {
			encoding: "utf8",
			env: { HOME: sandbox.home, PATH: "/usr/bin:/bin" },
		});
		expect(version.stdout).toContain(`castro ${pkg.build}`);
		// Its temporary folder is gone, the downloads in it included.
		expect(readdirSync(sandbox.env.TMPDIR ?? "").filter((name) => name.startsWith("castro-install."))).toEqual([]);
	});

	test("runs nothing when its download was cut short", async ({ sandbox }) => {
		const script = release(sandbox);
		const whole = readFileSync(script, "utf8");
		for (const cut of [whole.indexOf("\n  download "), whole.lastIndexOf("install_castro")]) {
			writeFileSync(script, whole.slice(0, cut));
			const installed = runInstallScript(sandbox, script);
			expect(installed.stdout).toBe("");
			expect(existsSync(join(sandbox.home, ".castro", "install"))).toBe(false);
		}
	});

	test("installs nothing from a package that is not the one it names", async ({ sandbox }) => {
		const installed = runInstallScript(sandbox, release(sandbox, "0".repeat(64)));
		expect(installed.status).toBe(1);
		expect(installed.stderr).toMatch(
			/^Installing Castro failed: .*castro-[^ ]+\.tar\.gz has the SHA-256 [0-9a-f]{64}, not 0{64}, which this script expects\.$/m,
		);
		expect(existsSync(join(sandbox.home, ".castro", "install"))).toBe(false);
	});
});

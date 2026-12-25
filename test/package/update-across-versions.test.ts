// castro update across versions (ADR-0026), against Castro's real releases on GitHub: this package keeps what an
// installed version reads of a newer one, 0.6.0 and the newest release update to it, and it updates to the newest
// release, which installs itself. In the first of its tests with releases, this package's installer and 0.6.0's each
// install plugins from scratch, reading the other's lockfiles, so the second test finds this package's there.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTrustedRoot } from "@sigstore/tuf";
import { afterAll, beforeAll, describe, expect, inject } from "vitest";
import { keepRelease } from "../../build/runtime-cache.ts";
import { verifyProvenance } from "../../src/setup/attestation.ts";
import { type DownloadedRelease, downloadRelease, latestRelease } from "../../src/setup/releases.ts";
import { NEOVIM, NODE, type RuntimePin } from "../../src/setup/runtimes.ts";
import { test } from "../pi/fixtures.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";

const castroPackage = inject("castroPackage");
const repository = join(import.meta.dirname, "..", "..");

/**
 * The last release that installs a release with its own installer rather than have the release install itself
 * (ADR-0026).
 * Each build must stay installable by it, so it can update, until a change needs otherwise, which is then your call.
 */
const LAST_INSTALLING_RELEASES = "0.6.0";

/** How long one install may take, a release's plugins cloned and its parsers compiled, on a busy Intel Mac. */
const INSTALL_MS = 600_000;

interface Manifest {
	name?: unknown;
	version?: unknown;
	castro?: { build?: unknown; node?: RuntimePin; neovim?: RuntimePin; releases?: unknown };
}

function manifestOf(dir: string): Manifest {
	return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
}

const build = String(manifestOf(castroPackage).castro?.build);

/** Castro's own command in a sandbox, run as you would, which fails the test when it fails. */
function installedCastro(sandbox: CastroSandbox) {
	const env = shellEnv(sandbox);
	const castro = async (args: string[]) => {
		const result = await sandbox.exec("castro", args, { env, timeoutMs: INSTALL_MS });
		expect(result.status, `castro ${args.join(" ")}:\n${result.stdout}\n${result.stderr}`).toBe(0);
		return result.stdout;
	};
	return {
		castro,
		current: async () => (await castro(["--version"])).split("\n")[0],
		/** Has this package install the package in a folder, as on a Mac without Castro. */
		install: async (from: string) => {
			const result = await sandbox.run(["update", "--from", from], { env, timeoutMs: INSTALL_MS });
			expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
		},
	};
}

describe("castro update across versions", () => {
	test("keeps what an installed version reads of a newer release", () => {
		const manifest = manifestOf(castroPackage);
		expect(manifest.name).toBe("castro");
		expect(manifest.castro?.build).toMatch(/^\d+\.\d+\.\d+(\+[0-9A-Za-z.]+)?$/);
		expect(build.startsWith(String(manifest.version))).toBe(true);
		const node = manifest.castro?.node;
		expect(node?.version).toMatch(/^\d+\.\d+\.\d+$/);
		for (const platform of ["darwin-arm64", "darwin-x64"] as const) {
			expect(node?.downloads[platform]).toEqual({
				file: `node-v${node?.version}-${platform}.tar.xz`,
				sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
			});
		}
		// Installed versions check a release's provenance against the repository and workflow they name themselves.
		expect(manifest.castro?.releases).toEqual({
			repository: "todor-jovanovski/castro",
			workflow: ".github/workflows/release.yml",
		});
		expect(existsSync(join(repository, ".github", "workflows", "release.yml"))).toBe(true);
		expect(existsSync(join(castroPackage, "bin", "castro.js"))).toBe(true);
		const help = spawnSync(process.execPath, [join(castroPackage, "bin", "castro.js"), "update", "--help"], {
			encoding: "utf8",
		});
		expect(help.stdout).toMatch(/--self\b/);
		expect(help.stdout).toMatch(/--from <folder>/);
		expect(help.stdout).toMatch(/--force\b/);
	});

	// Each installs two versions from scratch, one after the other.
	describe.concurrent("with Castro's real releases", { timeout: 4 * INSTALL_MS }, () => {
		const releases = new Map<string, DownloadedRelease>();
		const trust = mkdtempSync(join(tmpdir(), "castro-sigstore-"));
		let latest = "";
		const release = (version: string) => {
			const downloaded = releases.get(version);
			if (!downloaded) throw new Error(`Castro ${version} was not downloaded`);
			return downloaded.pkg.dir;
		};

		beforeAll(async () => {
			const source = { repository: "todor-jovanovski/castro", workflow: ".github/workflows/release.yml" };
			const newest = await latestRelease(source);
			if (!newest) throw new Error("Castro has no release to update from");
			latest = newest.version;
			const trustedRoot = await getTrustedRoot({ cachePath: trust });
			for (const version of new Set([latest, LAST_INSTALLING_RELEASES])) {
				const downloaded = await downloadRelease(source, { tag: `v${version}`, version }, (bundle, expected) =>
					verifyProvenance(bundle, expected, trustedRoot),
				);
				releases.set(version, downloaded);
				// Each release's Node and Neovim, kept beside this package's for the installers to take.
				const { node, neovim } = manifestOf(downloaded.pkg.dir).castro ?? {};
				if (node) await keepRelease(NODE, node);
				if (neovim) await keepRelease(NEOVIM, neovim);
			}
		}, INSTALL_MS);
		afterAll(() => {
			for (const downloaded of releases.values()) downloaded.dispose();
			rmSync(trust, { recursive: true, force: true });
		});

		test("0.6.0 updates to this package with its own installer", async ({ sandbox }) => {
			const { castro, current, install } = installedCastro(sandbox);
			// On a Node this package downloads for it.
			await install(release(LAST_INSTALLING_RELEASES));
			expect(await current()).toBe(`castro ${LAST_INSTALLING_RELEASES}`);

			// It reads this package's files, its plugins' and tools' lockfiles among them, since nothing of this package is
			// installed yet.
			expect(await castro(["update", "--from", castroPackage])).toContain(`Castro ${build} is now the current version`);
			expect(await current()).toBe(`castro ${build}`);
		});

		test("this package updates to the newest release by the release's own installer, and the release to this package", async ({
			sandbox,
		}) => {
			const { castro, current, install } = installedCastro(sandbox);
			await seedEditorPlugins(sandbox.home, castroPackage);
			await install(castroPackage);
			expect(await current()).toBe(`castro ${build}`);

			// This package checks the newest release and has the release install itself.
			const toLatest = await castro(["update", "--force"]);
			expect(toLatest).toContain(`Castro ${latest}'s package is the one`);
			expect(toLatest).toContain(`Castro ${latest} is now the current version`);
			expect(await current()).toBe(`castro ${latest}`);

			expect(await castro(["update", "--from", castroPackage])).toContain(`Castro ${build} is now the current version`);
			expect(await current()).toBe(`castro ${build}`);
		});
	});
});

/**
 * The environment of a shell with castro installed, with only the system's own programs beside it, as on a Mac with
 * Xcode's Command Line Tools, Castro's releases on GitHub itself, and the runtimes kept for the tests.
 */
function shellEnv(sandbox: CastroSandbox): Record<string, string> {
	return {
		PATH: `${join(sandbox.home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
		CASTRO_RELEASES_URL: "https://github.com",
		CASTRO_NODE_MIRROR: inject("nodeMirror"),
		CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
	};
}

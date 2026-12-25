// castro update across versions (ADR-0026), against Castro's newest release on GitHub: this package keeps what an
// installed version reads of a newer one, updates to the release, which installs itself, and back from it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTrustedRoot } from "@sigstore/tuf";
import { describe, expect, inject } from "vitest";
import { keepRelease } from "../../build/runtime-cache.ts";
import { verifyProvenance } from "../../src/setup/attestation.ts";
import { downloadRelease, latestRelease } from "../../src/setup/releases.ts";
import { isRuntimePin, RUNTIMES, type RuntimePin } from "../../src/setup/runtimes.ts";
import { test } from "../pi/fixtures.ts";
import type { CastroSandbox } from "../support/sandbox.ts";

const castroPackage = inject("castroPackage");
const repository = join(import.meta.dirname, "..", "..");

/** How long one install may take, a release's downloads among it, on a busy Intel Mac. */
const INSTALL_MS = 600_000;

interface Manifest {
	name?: unknown;
	version?: unknown;
	castro?: { build?: unknown; node?: RuntimePin; releases?: unknown };
}

const manifest = JSON.parse(readFileSync(join(castroPackage, "package.json"), "utf8")) as Manifest;
const build = String(manifest.castro?.build);

describe("castro update across versions", () => {
	test("keeps what an installed version reads of a newer release", () => {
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

	test("updates to the newest release by the release's own installer, and back to this package", {
		timeout: 4 * INSTALL_MS,
	}, async ({ sandbox }) => {
		const env = shellEnv(sandbox);
		const castro = async (...args: string[]) => {
			const result = await sandbox.exec("castro", args, { env, timeoutMs: INSTALL_MS });
			expect(result.status, `castro ${args.join(" ")}:\n${result.stdout}\n${result.stderr}`).toBe(0);
			return result.stdout;
		};
		const current = async () => (await castro("--version")).split("\n")[0];
		const latest = await keepNewestRelease();
		const installed = await sandbox.run(["update", "--from", castroPackage], { env, timeoutMs: INSTALL_MS });
		expect(installed.status, `${installed.stdout}\n${installed.stderr}`).toBe(0);

		// This package checks the newest release and has the release install itself.
		const toLatest = await castro("update", "--force");
		expect(toLatest).toContain(`Castro ${latest}'s package is the one`);
		expect(toLatest).toContain(`Castro ${latest} is now the current version`);
		expect(await current()).toBe(`castro ${latest}`);

		expect(await castro("update", "--from", castroPackage)).toContain(`Castro ${build} is now the current version`);
		expect(await current()).toBe(`castro ${build}`);
		await castro("rollback");
		expect(await current()).toBe(`castro ${latest}`);
	});
});

/** Keeps the runtimes of Castro's newest release beside this package's, for its installer to take; returns its version. */
async function keepNewestRelease(): Promise<string> {
	const source = { repository: "todor-jovanovski/castro", workflow: ".github/workflows/release.yml" };
	const newest = await latestRelease(source);
	if (!newest) throw new Error("Castro has no release to update to");
	const trust = mkdtempSync(join(tmpdir(), "castro-sigstore-"));
	try {
		const trustedRoot = await getTrustedRoot({ cachePath: trust });
		const downloaded = await downloadRelease(source, newest, (bundle, expected) =>
			verifyProvenance(bundle, expected, trustedRoot),
		);
		try {
			const pins = JSON.parse(readFileSync(join(downloaded.pkg.dir, "package.json"), "utf8")).castro;
			for (const runtime of RUNTIMES) {
				const pin = pins[runtime.dir];
				if (isRuntimePin(runtime, pin)) await keepRelease(runtime, pin);
			}
		} finally {
			downloaded.dispose();
		}
	} finally {
		rmSync(trust, { recursive: true, force: true });
	}
	return newest.version;
}

/**
 * The environment of a shell with castro installed, with only the system's own programs beside it, as on a Mac with
 * Xcode's Command Line Tools, Castro's releases on GitHub itself, and the runtimes kept for the tests.
 */
function shellEnv(sandbox: CastroSandbox): Record<string, string> {
	return {
		PATH: `${join(sandbox.home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
		CASTRO_RELEASES_URL: "https://github.com",
		...inject("runtimeMirrors"),
	};
}

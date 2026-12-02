// castro update from Castro's releases (ADR-0021), against a stand-in for GitHub's web, and the notice of a newer
// release in the agent. Installing a release whose provenance verifies needs a real attestation by Castro's release
// workflow, which only a published release has, so these cover what castro update decides before downloading; the
// download and its checks are covered by src/setup/releases.test.ts and src/setup/attestation.test.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import { readCastroPackage } from "../../src/setup/castro-package.ts";
import { startReleasesServer } from "../support/releases-server.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

const castroPackage = inject("castroPackage");
const pkg = readCastroPackage(castroPackage);
const repository = pkg.releases?.repository ?? "";

async function install(sandbox: CastroSandbox): Promise<void> {
	seedEditorPlugins(sandbox.home, castroPackage);
	const installed = await sandbox.run(["update", "--from", castroPackage], {
		env: { CASTRO_NODE_MIRROR: inject("nodeMirror"), CASTRO_NEOVIM_MIRROR: inject("neovimMirror") },
		timeoutMs: 120_000,
	});
	expect(installed.status, installed.stderr).toBe(0);
}

describe.concurrent("castro update from releases", { timeout: 240_000 }, () => {
	test("keeps a version as new as the newest release, saying how to install the release anyway", async ({
		sandbox,
	}) => {
		await install(sandbox);
		/** What castro update says with a newest release, which the version installed is as new as. */
		const check = async (latest: string) => {
			const server = await startReleasesServer({ repository, latestTag: `v${latest}` });
			try {
				const updated = await sandbox.run(["update"], { env: { CASTRO_RELEASES_URL: server.url } });
				expect(updated.status, updated.stderr).toBe(0);
				expect(server.requests).toEqual([`/${repository}/releases/latest`]);
				return updated.stdout;
			} finally {
				await server.close();
			}
		};
		const older = `Castro ${pkg.build} is as new as the newest release, 0.0.0, or newer; castro update --force installs that release.`;
		expect(await check("0.0.0")).toContain(older);
		expect(readFileSync(join(sandbox.home, ".castro", "logs", "castro.log"), "utf8")).toContain(
			`update: checked the releases: ${older}`,
		);
		// The package is a local build of its version, or, when CI builds a release, that release itself.
		expect(await check(pkg.version)).toContain(
			pkg.build === pkg.version
				? `Castro ${pkg.version} is the newest release.`
				: `Castro ${pkg.build} is as new as the newest release, ${pkg.version}, or newer; castro update --force installs that release.`,
		);
	});

	test("says when there is no release, and fails when GitHub shows none", async ({ sandbox }) => {
		await install(sandbox);
		const none = await startReleasesServer({ repository });
		try {
			const updated = await sandbox.run(["update"], { env: { CASTRO_RELEASES_URL: none.url } });
			expect(updated.status, updated.stderr).toBe(0);
			expect(updated.stdout).toContain(`Castro has no releases yet; ${pkg.build} stays current.`);
		} finally {
			await none.close();
		}
		const hidden = await startReleasesServer({ repository: "someone/else" });
		try {
			const updated = await sandbox.run(["update"], { env: { CASTRO_RELEASES_URL: hidden.url } });
			expect(updated.status).toBe(1);
			expect(updated.stderr).toContain(`castro update: GitHub shows no releases of ${repository}`);
		} finally {
			await hidden.close();
		}
	});

	test("an agent says a newer release is out, from what the last check found", async ({ sandbox }) => {
		await install(sandbox);
		writeFileSync(
			join(sandbox.home, ".castro", "install", "release-check.json"),
			JSON.stringify({ checkedAt: new Date().toISOString(), latest: "99.0.0" }),
		);
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen("Castro 99.0.0 is out; castro update installs it.", 30_000);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});

// castro update from Castro's releases (ADR-0021), against a stand-in for GitHub's web, and the notice of a newer
// release in the agent. Installing a release whose provenance verifies needs a real attestation by Castro's release
// workflow, which only a published release has, so these cover what castro update decides before downloading; the
// download and its checks are covered by src/setup/releases.test.ts and src/setup/attestation.test.ts.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { readCastroPackage } from "../../src/setup/castro-package.ts";
import { compareVersions } from "../../src/setup/versions.ts";
import { useSandbox } from "../pi/fixtures.ts";
import { scriptedModel } from "../pi/scripted-model.ts";
import { startReleasesServer } from "../support/releases-server.ts";
import { type CastroSandbox, INSTALL_MS, STARTUP_MS } from "../support/sandbox.ts";

const castroPackage = inject("castroPackage");
const pkg = readCastroPackage(castroPackage);
const repository = pkg.releases?.repository ?? "";

/** One sandbox with Castro installed for the whole file, whose tests take their turns in it: installing is the slow part. */
const test = base.extend<{ $file: { sandbox: CastroSandbox } }>({
	sandbox: [
		// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
		({}, use) =>
			useSandbox(async (sandbox) => {
				const installed = await sandbox.run(["update", "--from", castroPackage], {
					env: inject("runtimeMirrors"),
					timeoutMs: INSTALL_MS,
				});
				expect(installed.status, installed.stderr).toBe(0);
				await use(sandbox);
			}),
		{ scope: "file" },
	],
});

// The first test's time counts the install.
describe("castro update from releases", { timeout: INSTALL_MS + 120_000 }, () => {
	test("keeps a version as new as the newest release, saying how to install the release anyway", async ({
		sandbox,
	}) => {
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

	test("an agent checks the releases, logs what it found and says only a newer one is out", async ({ sandbox }) => {
		const castroLog = () => readFileSync(join(sandbox.home, ".castro", "logs", "castro.log"), "utf8");
		const releaseCheck = join(sandbox.home, ".castro", "install", "release-check.json");
		/** Runs an agent that finds the newest release on GitHub, until it logs what it found; returns all it wrote. */
		const agentFinding = async (latest: string, found: string): Promise<string> => {
			rmSync(releaseCheck, { force: true });
			const loggedBefore = castroLog().length;
			const server = await startReleasesServer({ repository, latestTag: `v${latest}` });
			const model = scriptedModel(sandbox, [{ text: "Hello." }]);
			const agent = sandbox.startTerminal(model.args, {
				env: { ...model.env, PI_OFFLINE: "", CASTRO_RELEASES_URL: server.url },
			});
			try {
				const deadline = Date.now() + STARTUP_MS;
				while (!castroLog().slice(loggedBefore).includes(`update: an agent checked the releases: ${found}\n`)) {
					if (Date.now() > deadline) throw new Error(`Castro never logged that ${found}:\n${agent.screen()}`);
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				if (compareVersions(latest, pkg.build) > 0) {
					await agent.waitForScreen(`Castro ${latest} is out; castro update installs it.`);
				}
				agent.write("\x04");
				await agent.waitForExit();
				expect(server.requests).toEqual([`/${repository}/releases/latest`]);
				expect(JSON.parse(readFileSync(releaseCheck, "utf8"))).toMatchObject({ latest });
				return agent.output();
			} finally {
				agent.dispose();
				await server.close();
			}
		};
		expect(await agentFinding(pkg.version, `the newest, ${pkg.version}, is no newer than ${pkg.build}`)).not.toContain(
			"is out;",
		);
		await agentFinding("99.0.0", `Castro 99.0.0 is out, newer than ${pkg.build}`);
	});

	test("an agent says a newer release is out, from what the last check found", async ({ sandbox }) => {
		writeFileSync(
			join(sandbox.home, ".castro", "install", "release-check.json"),
			JSON.stringify({ checkedAt: new Date().toISOString(), latest: "99.0.0" }),
		);
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen("Castro 99.0.0 is out; castro update installs it.", STARTUP_MS);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});

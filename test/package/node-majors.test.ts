// Moving between versions of Castro that run on different Node major versions, as castro update and castro rollback
// do when Castro moves to a new Node (ADR-0022): each major version's pi packages in folders of their own, built for
// its Node, installed as a version becomes current and removed once no installed version runs that Node.
// test/fixtures/other-node holds the pin of a Node of another major version than .node-version's, since pin-node keeps
// one pin in build/node.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { expect, inject } from "vitest";
import { keepRelease } from "../../build/runtime-cache.ts";
import { pinnedNodeVersion } from "../../build/runtimes.ts";
import { nodeMajor, packageFolderSuffix } from "../../src/setup/package-folders.ts";
import { NODE, type RuntimePin } from "../../src/setup/runtimes.ts";
import { test } from "../pi/fixtures.ts";
import { scriptedModel } from "../pi/scripted-model.ts";
import { startNpmRegistry } from "../support/npm-registry.ts";
import { type CastroSandbox, INSTALL_MS } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";

const castroPackage = inject("castroPackage");
const { build } = (
	JSON.parse(readFileSync(join(castroPackage, "package.json"), "utf8")) as { castro: { build: string } }
).castro;
const fixtures = new URL("../fixtures/other-node/", import.meta.url).pathname;
const [otherPinFile] = readdirSync(fixtures);
const otherNode = JSON.parse(readFileSync(join(fixtures, otherPinFile as string), "utf8")) as RuntimePin;
const pinnedMajor = nodeMajor(pinnedNodeVersion());
const otherMajor = nodeMajor(otherNode.version);
const PROBE = "npm:castro-abi-probe@1.0.0";

/** A copy of the built package under another build id, on otherNode's Node when given it. */
async function variant(sandbox: CastroSandbox, suffix: string, node?: RuntimePin): Promise<string> {
	const dir = join(sandbox.root, `build-${suffix}`);
	await cp(castroPackage, dir, { recursive: true });
	const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	manifest.castro.build = `${build}.${suffix}`;
	if (node) manifest.castro.node = node;
	writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
	await seedEditorPlugins(sandbox.home, dir);
	return dir;
}

test("castro update and castro rollback keep each Node major version's pi packages apart", {
	timeout: 600_000,
}, async ({ sandbox }) => {
	if (pinnedMajor === otherMajor) throw new Error(`test/fixtures/other-node must pin a Node other than ${pinnedMajor}`);
	const registry = await startNpmRegistry(join(sandbox.root, "registry"), [
		{
			name: "castro-abi-probe",
			version: "1.0.0",
			scripts: { postinstall: "node -e \"require('fs').writeFileSync('abi.txt', process.versions.modules)\"" },
		},
	]);
	try {
		const env = {
			PATH: `${join(sandbox.home, ".local", "bin")}:/usr/bin:/bin`,
			CASTRO_NODE_MIRROR: await keepRelease(NODE, otherNode),
			CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
			npm_config_registry: registry.url,
			npm_config_cache: join(sandbox.root, "npm-cache"),
		};
		const online = { ...env, PI_OFFLINE: "" };
		const castro = (args: string[], extra: Record<string, string> = online) =>
			sandbox.exec("castro", args, { env: extra, timeoutMs: INSTALL_MS });
		const probe = (major: number) =>
			join(sandbox.agentDir, `npm${packageFolderSuffix(major)}`, "node_modules", "castro-abi-probe");
		const abiOf = async (buildId: string) =>
			(
				await sandbox.exec(join(sandbox.home, ".castro", "install", "versions", buildId, "node", "bin", "node"), [
					"-p",
					"process.versions.modules",
				])
			).stdout.trim();
		mkdirSync(sandbox.agentDir, { recursive: true });
		writeFileSync(join(sandbox.agentDir, "settings.json"), JSON.stringify({ packages: [PROBE] }));

		await seedEditorPlugins(sandbox.home, castroPackage);
		const first = await sandbox.run(["update", "--from", castroPackage], { env: online, timeoutMs: INSTALL_MS });
		expect(first.status, first.stderr).toBe(0);
		expect(first.stdout).toContain(`Installing ${PROBE} for Node ${pinnedMajor}`);

		// Offline, the version on the other Node becomes current without its packages, and says so, as its agents do.
		const other = await variant(sandbox, `node${otherMajor}`, otherNode);
		const offline = await castro(["update", "--from", other], { ...env, PI_OFFLINE: "1" });
		expect(offline.status, offline.stderr).toBe(0);
		expect(offline.stdout).toContain(`Offline, so ${PROBE} is not installed for Node ${otherMajor} yet.`);
		expect(existsSync(probe(otherMajor))).toBe(false);
		mkdirSync(join(sandbox.cwd, ".castro", "npm-node99"), { recursive: true });
		const model = scriptedModel(sandbox, [{ text: "Done." }]);
		const agent = await castro([...model.args, "-p", "Hello"], { ...env, ...model.env, PI_OFFLINE: "1" });
		expect(agent.status, agent.stderr).toBe(0);
		expect(agent.stderr).toContain(`Offline, so pi left out ${PROBE}, not installed for Node ${otherMajor} yet.`);
		// No installed version runs Node 99, so the project's folder for it goes as an agent starts.
		expect(existsSync(join(sandbox.cwd, ".castro", "npm-node99"))).toBe(false);

		// Online, becoming current again installs them, built for that Node.
		const again = await castro(["update", "--from", other]);
		expect(again.status, again.stderr).toBe(0);
		expect(again.stdout).toContain(`Installing ${PROBE} for Node ${otherMajor}`);
		expect(readFileSync(join(probe(otherMajor), "abi.txt"), "utf8")).toBe(await abiOf(`${build}.node${otherMajor}`));
		expect(readFileSync(join(probe(pinnedMajor), "abi.txt"), "utf8")).toBe(await abiOf(build));

		const back = await castro(["rollback"]);
		expect(back.status, back.stderr).toBe(0);
		expect(back.stdout).not.toContain("Installing");

		// Once no installed version runs the other Node, its package folders go with it.
		const latest = await castro(["update", "--from", await variant(sandbox, "latest")]);
		expect(latest.status, latest.stderr).toBe(0);
		expect(readdirSync(join(sandbox.home, ".castro", "install", "versions")).sort()).toEqual(
			[build, `${build}.latest`].sort(),
		);
		expect(existsSync(probe(otherMajor))).toBe(false);
		expect(existsSync(join(probe(pinnedMajor), "abi.txt"))).toBe(true);
	} finally {
		registry.close();
	}
});

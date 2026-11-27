// Installing the built package as you would, on the real pinned Node (ADR-0004, ADR-0016).

import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import { pinnedNeovim, pinnedNodeVersion } from "../../build/runtimes.ts";
import { startNpmRegistry } from "../support/npm-registry.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

const castroPackage = inject("castroPackage");
const nodeMirror = inject("nodeMirror");
const neovimMirror = inject("neovimMirror");
const { build } = (
	JSON.parse(readFileSync(join(castroPackage, "package.json"), "utf8")) as { castro: { build: string } }
).castro;

/**
 * The environment of a shell with castro installed: the launcher's link first on the PATH, then a `node` that is not
 * Castro's, so a test can tell which Node ran.
 */
function shellEnv(sandbox: CastroSandbox): Record<string, string> {
	const otherNode = join(sandbox.root, "other-node");
	mkdirSync(otherNode, { recursive: true });
	writeFileSync(join(otherNode, "node"), '#!/bin/sh\necho "the PATH\'s node"\n');
	chmodSync(join(otherNode, "node"), 0o755);
	return {
		PATH: `${join(sandbox.home, ".local", "bin")}:${otherNode}:/usr/bin:/bin`,
		CASTRO_NODE_MIRROR: nodeMirror,
		CASTRO_NEOVIM_MIRROR: neovimMirror,
	};
}

/** Installs the built package as you first would, by running it from its folder. */
async function install(sandbox: CastroSandbox, env: Record<string, string>, from = castroPackage) {
	seedEditorPlugins(sandbox.home, from);
	const result = await sandbox.run(["update", "--from", from], { env, timeoutMs: 120_000 });
	expect(result.status, result.stderr).toBe(0);
	return result;
}

describe.concurrent("castro update --from", () => {
	test("installs a build that runs on its own Node, whatever node the PATH has, with its own Neovim", async ({
		sandbox,
	}) => {
		const env = shellEnv(sandbox);
		const installed = await install(sandbox, env);
		expect(installed.stdout).toContain(`Castro ${build} is now the current version.`);

		const version = await sandbox.exec("castro", ["--version"], { env });
		expect(version.stdout).toMatch(
			new RegExp(
				`^castro ${build.replaceAll("+", "\\+")}\npi \\S+\nnode ${pinnedNodeVersion()}\nneovim ${pinnedNeovim().version}\n$`,
			),
		);
		const neovim = await sandbox.exec(
			join(sandbox.home, ".castro", "install", "versions", build, "neovim", "bin", "nvim"),
			["--version"],
		);
		expect(neovim.stdout.split("\n")[0]).toBe(`NVIM v${pinnedNeovim().version}`);
	});

	test("switches between builds with castro rollback", async ({ sandbox }) => {
		const env = shellEnv(sandbox);
		await install(sandbox, env);
		const other = join(sandbox.root, "other-build");
		cpSync(castroPackage, other, { recursive: true });
		const manifest = JSON.parse(readFileSync(join(other, "package.json"), "utf8"));
		manifest.castro.build = `${build}.other`;
		writeFileSync(join(other, "package.json"), JSON.stringify(manifest));
		seedEditorPlugins(sandbox.home, other);
		const second = await sandbox.exec("castro", ["update", "--from", other], { env, timeoutMs: 120_000 });
		expect(second.stdout).toContain(`castro rollback returns to ${build}.`);

		const firstLine = async () => (await sandbox.exec("castro", ["--version"], { env })).stdout.split("\n")[0];
		expect(await firstLine()).toBe(`castro ${build}.other`);
		expect((await sandbox.exec("castro", ["rollback"], { env })).status).toBe(0);
		expect(await firstLine()).toBe(`castro ${build}`);
	});

	test("keeps Castro's Node off the PATH of the agent's commands", async ({ sandbox }) => {
		const env = shellEnv(sandbox);
		await install(sandbox, env);
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: 'command -v node; node; printf "%s" "$PATH"' } }] },
			{ text: "Done." },
		]);
		const result = await sandbox.exec("castro", [...model.args, "--mode", "json", "-p", "Which node?"], {
			env: { ...env, ...model.env },
		});
		expect(result.status, result.stderr).toBe(0);
		const output = result.stdout
			.split("\n")
			.filter((line) => line.includes('"tool_execution_end"'))
			.map((line) => JSON.parse(line).result.content[0].text as string)
			.join("");
		expect(output).toContain(join(sandbox.root, "other-node", "node"));
		expect(output).toContain("the PATH's node");
		expect(output).not.toContain(".castro/install");
	});

	test("installs packages with npm on Castro's own Node, so their scripts run on it", async ({ sandbox }) => {
		const env = shellEnv(sandbox);
		await install(sandbox, env);
		const registry = await startNpmRegistry(join(sandbox.root, "registry"), [
			{
				name: "castro-npm-probe",
				version: "1.0.0",
				scripts: { postinstall: "node -e \"require('fs').writeFileSync(process.env.PROBE_OUT, process.version)\"" },
			},
		]);
		try {
			const recorded = join(sandbox.root, "postinstall-node.txt");
			const result = await sandbox.exec("castro", ["install", "npm:castro-npm-probe@1.0.0"], {
				env: {
					...env,
					PI_OFFLINE: "",
					PROBE_OUT: recorded,
					npm_config_registry: registry.url,
					npm_config_cache: join(sandbox.root, "npm-cache"),
				},
				timeoutMs: 120_000,
			});
			expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
			expect(readFileSync(recorded, "utf8")).toBe(`v${pinnedNodeVersion()}`);
		} finally {
			registry.close();
		}
	});

	test("says Castro has no releases to update from yet, and where pi comes from", async ({ sandbox }) => {
		const update = await sandbox.run(["update"]);
		expect(update.status).toBe(1);
		expect(update.stderr).toContain("castro update --from <folder> installs a local build");
		const pi = await sandbox.run(["update", "pi"]);
		expect(pi.status).toBe(1);
		expect(pi.stderr).toContain("pi comes with Castro");
	});
});

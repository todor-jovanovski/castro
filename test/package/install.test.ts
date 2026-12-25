// Installing the built package as you would, on the real pinned Node (ADR-0004, ADR-0016).

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import { pinnedNodeVersion } from "../../build/runtimes.ts";
import { type OpenSessionRecord, openSessions } from "../../src/sessions/open-sessions.ts";
import { nodeMajor, packageFolderSuffix } from "../../src/setup/package-folders.ts";
import { test as sandboxTest, useSandbox } from "../pi/fixtures.ts";
import { scriptedModel } from "../pi/scripted-model.ts";
import { startNpmRegistry } from "../support/npm-registry.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { AGENT_READY, INSTALL_MS, STARTUP_MS } from "../support/sandbox.ts";
import { TerminalSession } from "../support/terminal.ts";

const castroPackage = inject("castroPackage");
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
		...inject("runtimeMirrors"),
	};
}

/** Installs the built package as you first would, by running it from its folder. */
async function install(sandbox: CastroSandbox, env: Record<string, string>) {
	const result = await sandbox.run(["update", "--from", castroPackage], { env, timeoutMs: INSTALL_MS });
	expect(result.status, result.stderr).toBe(0);
	return result;
}

/** Installs the built package again as another build, with the castro installed, as an update would. */
async function installOtherBuild(sandbox: CastroSandbox, env: Record<string, string>) {
	const other = join(sandbox.root, "other-build");
	await cp(castroPackage, other, { recursive: true });
	const manifest = JSON.parse(readFileSync(join(other, "package.json"), "utf8"));
	manifest.castro.build = `${build}.other`;
	writeFileSync(join(other, "package.json"), JSON.stringify(manifest));
	const result = await sandbox.exec("castro", ["update", "--from", other], { env, timeoutMs: INSTALL_MS });
	expect(result.status, result.stderr).toBe(0);
	return result;
}

/** Castro as one install left it, with the environment of a shell that has it and what the install said. */
interface Installed {
	sandbox: CastroSandbox;
	env: Record<string, string>;
	said: string;
}

/** Tests with a sandbox of their own, or the one Castro is installed into once for the whole file. */
const test = sandboxTest.extend<{ $file: { installed: Installed } }>({
	installed: [
		// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
		({}, use) =>
			useSandbox(async (sandbox) => {
				const env = shellEnv(sandbox);
				const { stdout: said } = await install(sandbox, env);
				await use({ sandbox, env, said });
			}),
		{ scope: "file" },
	],
});

async function eventually(check: () => boolean, what: string, ms = 30_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

// What one install leaves, which these tests look at one after another, in this order: castro doctor counts no session
// before an agent keeps one, and the npm package comes last, since every agent after it loads it.
describe("a Castro installed with castro update --from", { timeout: INSTALL_MS + 120_000 }, () => {
	test("installs a build that runs on its own Node, whatever node the PATH has", async ({
		installed: { sandbox, env, said },
	}) => {
		expect(said).toContain(`Castro ${build} is now the current version.`);

		const version = await sandbox.exec("castro", ["--version"], { env });
		expect(version.stdout).toMatch(
			new RegExp(`^castro ${build.replaceAll("+", "\\+")}\npi \\S+\nnode ${pinnedNodeVersion()}\n$`),
		);
	});

	// Without CI's second try, which would find put back what the first found the install had left wrong.
	test("links pi's ripgrep and fd to the version's own, which castro doctor puts back", { retry: 0 }, async ({
		installed: { sandbox, env },
	}) => {
		const doctor = async () => {
			const checked = await sandbox.exec("castro", ["doctor"], { env });
			expect(checked.status, checked.stderr).toBe(0);
			return checked.stdout;
		};
		expect(await doctor()).toBe(
			[
				"ok  agent search tools: pi's ripgrep and fd are Castro's own",
				"ok  session history: 0 session files take 0 bytes, and the history index 0 bytes, keeping 12 months of them; Castro never deletes them, as history.delete-sessions-after-months in ~/.castro/config.toml is unset",
				"",
			].join("\n"),
		);
		const link = join(sandbox.agentDir, "bin", "rg");
		const own = realpathSync(join(sandbox.home, ".castro", "install", "versions", build, "ripgrep", "rg"));
		expect(readlinkSync(link)).toBe(own);
		// As pi leaves its own download there, when it looked before Castro linked its tools.
		rmSync(link);
		writeFileSync(link, "pi's own download");
		expect(await doctor()).toContain("fixed  agent search tools: linked pi's rg to Castro's own\n");
		expect(readlinkSync(link)).toBe(own);
	});

	test("keeps Castro's Node off the PATH of the agent's commands", async ({ installed: { sandbox, env } }) => {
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

	test("installs packages with npm on Castro's own Node, so their scripts run on it, into that Node's folder", async ({
		installed: { sandbox, env },
	}) => {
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
			// pi's own name, npm, on Node 24, which every version of Castro ran on before.
			const folder = `npm${packageFolderSuffix(nodeMajor(pinnedNodeVersion()))}`;
			expect(existsSync(join(sandbox.agentDir, folder, "node_modules", "castro-npm-probe", "package.json"))).toBe(true);
		} finally {
			registry.close();
		}
	});
});

// Each test installs once or twice, and runs a few steps beside.
describe.concurrent("castro update --from", { timeout: 2 * INSTALL_MS + 120_000 }, () => {
	test("switches between builds with castro rollback", async ({ sandbox }) => {
		const env = shellEnv(sandbox);
		await install(sandbox, env);
		const second = await installOtherBuild(sandbox, env);
		expect(second.stdout).toContain(`castro rollback returns to ${build}.`);

		const firstLine = async () => (await sandbox.exec("castro", ["--version"], { env })).stdout.split("\n")[0];
		expect(await firstLine()).toBe(`castro ${build}.other`);
		expect((await sandbox.exec("castro", ["rollback"], { env })).status).toBe(0);
		expect(await firstLine()).toBe(`castro ${build}`);
	});

	test("tells an agent of another version becoming current, and restarts it on that version", async ({ sandbox }) => {
		const env = shellEnv(sandbox);
		await install(sandbox, env);
		const model = scriptedModel(sandbox, [{ text: "Hello there." }]);
		const agent = TerminalSession.start(join(sandbox.home, ".local", "bin", "castro"), model.args, {
			cwd: sandbox.cwd,
			env: { ...sandbox.env, ...env, ...model.env },
		});
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Hi\r");
			await agent.waitForScreen("Hello there.", 30_000);
			const [before] = openSessions(sandbox.home);
			expect(before?.castro).toBe(build);

			// The update and the agent both say that the agent runs another version, and how it moves.
			const updated = await installOtherBuild(sandbox, env);
			expect(updated.stdout).toContain(
				`An open agent still runs another version; /restart in it starts it on Castro ${build}.other.`,
			);
			await agent.waitForScreen(`Castro ${build}.other is now the current version; /restart starts this agent on it.`);
			agent.write("/restart\r");
			let after: OpenSessionRecord | undefined;
			await eventually(() => {
				[after] = openSessions(sandbox.home);
				return after?.castro === `${build}.other`;
			}, "the agent restarting on the other build");
			expect(after?.pid).toBe(before?.pid);
			expect(after?.session.id).toBe(before?.session.id);
			await agent.waitForScreen(`Restarted on Castro ${build}.other, from ${build}`, 30_000);
			await agent.waitForScreen("Hello there.");
			expect(agent.screen()).not.toContain("is now the current version");

			agent.write("\x04");
			expect((await agent.waitForExit()).exitCode).toBe(0);
		} finally {
			agent.dispose();
		}
	});

	test("says where pi comes from", async ({ sandbox }) => {
		const pi = await sandbox.run(["update", "pi"]);
		expect(pi.status).toBe(1);
		expect(pi.stderr).toContain("pi comes with Castro");
	});
});

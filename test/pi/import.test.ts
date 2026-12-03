// castro import and the offer before the first session, on the built package (ADR-0015).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect } from "vitest";
import { pinnedNodeVersion } from "../../build/runtimes.ts";
import { nodeMajor, packageFolderSuffix } from "../../src/setup/package-folders.ts";
import { startNpmRegistry } from "../support/npm-registry.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

function write(sandbox: CastroSandbox, files: Record<string, string | object>): void {
	for (const [path, content] of Object.entries(files)) {
		const full = join(sandbox.home, path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
	}
}

const readJson = (sandbox: CastroSandbox, path: string) => JSON.parse(readFileSync(join(sandbox.home, path), "utf8"));

/** A pi setup with a skill, settings, an API key and a subscription login. */
function piSetup(sandbox: CastroSandbox, settings: object = {}): void {
	write(sandbox, {
		".pi/agent/settings.json": { defaultThinkingLevel: "high", ...settings },
		".pi/agent/skills/review/SKILL.md": "---\nname: review\ndescription: Review a change\n---\nReview it.\n",
		".pi/agent/auth.json": {
			openai: { type: "api_key", key: "sk-castro-test" },
			anthropic: { type: "oauth", access: "a", refresh: "r", expires: 0 },
		},
	});
}

describe("castro import", () => {
	// The import installs a package with npm, which may take up to 120 s when every test file runs at once.
	test("imports what is ticked by default, packages at the versions pi has", { timeout: 150_000 }, async ({
		sandbox,
	}) => {
		piSetup(sandbox, { packages: ["npm:castro-import-probe"] });
		write(sandbox, { ".pi/agent/npm/node_modules/castro-import-probe/package.json": { version: "1.0.0" } });
		const registry = await startNpmRegistry(join(sandbox.root, "registry"), [
			{ name: "castro-import-probe", version: "1.0.0" },
			{ name: "castro-import-probe", version: "2.0.0" },
		]);
		try {
			const result = await sandbox.run(["import", "--yes"], {
				env: { PI_OFFLINE: "", npm_config_registry: registry.url, npm_config_cache: join(sandbox.root, "npm-cache") },
				timeoutMs: 120_000,
			});
			expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
			expect(result.stdout).toContain("Sign in to anthropic in castro with /login.");
		} finally {
			registry.close();
		}

		const agent = ".castro/agent";
		const npm = `npm${packageFolderSuffix(nodeMajor(pinnedNodeVersion()))}`;
		expect(readJson(sandbox, `${agent}/${npm}/node_modules/castro-import-probe/package.json`).version).toBe("1.0.0");
		expect(readJson(sandbox, `${agent}/settings.json`)).toMatchObject({
			defaultThinkingLevel: "high",
			packages: ["npm:castro-import-probe"],
		});
		expect(existsSync(join(sandbox.home, agent, "skills", "review", "SKILL.md"))).toBe(true);
		expect(Object.keys(readJson(sandbox, `${agent}/auth.json`))).toEqual(["openai"]);
		expect(Object.keys(readJson(sandbox, ".pi/agent/auth.json")).sort()).toEqual(["anthropic", "openai"]);

		const again = await sandbox.run(["import", "--list"]);
		expect(again.stdout).toContain("Move the anthropic login from pi");
		expect(again.stdout).not.toContain("Skill review");
	});

	test("offers your pi setup once, before the first session, and loads what it imports", async ({ sandbox }) => {
		piSetup(sandbox);
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const first = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await first.waitForScreen("Castro found your pi setup");
			first.write("\r");
			await first.waitForScreen("Import into Castro");
			first.write("\r");
			await first.waitForScreen("escape interrupt", 20_000);
			expect(existsSync(join(sandbox.agentDir, "skills", "review", "SKILL.md"))).toBe(true);
			first.write("\x04");
			await first.waitForExit();
		} finally {
			first.dispose();
		}
		expect(readJson(sandbox, ".castro/import-offers.json").setupOffered).toBe(true);

		const second = sandbox.startTerminal(model.args, { env: model.env });
		try {
			const screen = await second.waitForScreen("escape interrupt", 20_000);
			expect(screen).not.toContain("Castro found your pi setup");
			second.write("\x04");
			await second.waitForExit();
		} finally {
			second.dispose();
		}
	});

	test("offers a project's .pi folder once, and a no is remembered", async ({ sandbox }) => {
		write(sandbox, { ".castro/import-offers.json": { setupOffered: true } });
		mkdirSync(join(sandbox.cwd, ".pi", "prompts"), { recursive: true });
		writeFileSync(join(sandbox.cwd, ".pi", "prompts", "ship.md"), "Ship it");
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const first = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await first.waitForScreen("This project has a pi setup in .pi");
			first.write("\x1b[B\r");
			await first.waitForScreen("escape interrupt", 20_000);
			first.write("\x04");
			await first.waitForExit();
		} finally {
			first.dispose();
		}
		expect(existsSync(join(sandbox.cwd, ".castro"))).toBe(false);
		expect(readJson(sandbox, ".castro/import-offers.json").answeredProjects).toEqual([sandbox.cwd]);
	});
});

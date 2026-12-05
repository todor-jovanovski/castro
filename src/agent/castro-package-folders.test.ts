import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR_NAME, DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type NpmRegistry, startNpmRegistry } from "../../test/support/npm-registry.ts";
import { useCastrosPackageFolders } from "./castro-package-folders.ts";

let root: string;
let agentDir: string;
let cwd: string;
let registry: NpmRegistry;
const npmEnvironment = ["npm_config_registry", "npm_config_cache", "npm_config_update_notifier"] as const;
const savedEnvironment = Object.fromEntries(npmEnvironment.map((name) => [name, process.env[name]]));

beforeAll(async () => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-package-folders-")));
	agentDir = join(root, "agent");
	cwd = join(root, "project");
	mkdirSync(cwd, { recursive: true });
	registry = await startNpmRegistry(join(root, "registry"), [{ name: "castro-folder-probe", version: "1.0.0" }]);
	process.env.npm_config_registry = registry.url;
	process.env.npm_config_cache = join(root, "npm-cache");
	process.env.npm_config_update_notifier = "false";
	// As on Node 26, whatever Node runs the tests.
	useCastrosPackageFolders({ major: 26, agentDir });
});

afterAll(() => {
	registry.close();
	for (const name of npmEnvironment) {
		if (savedEnvironment[name] === undefined) delete process.env[name];
		else process.env[name] = savedEnvironment[name];
	}
	rmSync(root, { recursive: true, force: true });
});

function packageManager(dir = agentDir): DefaultPackageManager {
	const settingsManager = SettingsManager.inMemory({}, { projectTrusted: true });
	return new DefaultPackageManager({ cwd, agentDir: dir, settingsManager, commandOutput: "capture" });
}

// Each install runs npm, which a busy Mac can take seconds to start.
describe("Castro's package folders on a Node major version other than 24", { timeout: 30_000 }, () => {
	it("installs your packages and a project's into folders named for that Node", async () => {
		const manager = packageManager();
		await manager.install("npm:castro-folder-probe@1.0.0");
		await manager.install("npm:castro-folder-probe@1.0.0", { local: true });

		const yours = join(agentDir, "npm-node26", "node_modules", "castro-folder-probe");
		const project = join(cwd, CONFIG_DIR_NAME, "npm-node26", "node_modules", "castro-folder-probe");
		expect(existsSync(join(yours, "package.json"))).toBe(true);
		expect(existsSync(join(project, "package.json"))).toBe(true);
		expect(manager.getInstalledPath("npm:castro-folder-probe@1.0.0", "user")).toBe(yours);
		expect(manager.getInstalledPath("npm:castro-folder-probe@1.0.0", "project")).toBe(project);
		expect(existsSync(join(agentDir, "npm"))).toBe(false);
		expect(existsSync(join(cwd, CONFIG_DIR_NAME, "npm"))).toBe(false);
	});

	it("installs a package for one session, with -e, into a temporary folder named for that Node", async () => {
		const resolved = await packageManager().resolveExtensionSources(["npm:castro-folder-probe@1.0.0"], {
			temporary: true,
		});
		expect(resolved.installFailures).toEqual([]);
		const temporary = join(agentDir, "tmp", "extensions");
		expect(existsSync(join(temporary, "npm-node26"))).toBe(true);
		expect(existsSync(join(temporary, "npm"))).toBe(false);
	});

	it("finds git packages in a folder named for that Node", () => {
		const clone = join(agentDir, "git-node26", "github.com", "someone", "castro-folder-probe");
		mkdirSync(clone, { recursive: true });
		expect(packageManager().getInstalledPath("git:github.com/someone/castro-folder-probe", "user")).toBe(clone);
		expect(existsSync(join(agentDir, "git"))).toBe(false);
	});

	it("leaves the package folders of a pi setup, which castro import reads, as pi names them", () => {
		const piDir = join(root, "pi-agent");
		const installed = join(piDir, "npm", "node_modules", "castro-folder-probe");
		mkdirSync(installed, { recursive: true });
		writeFileSync(join(installed, "package.json"), JSON.stringify({ name: "castro-folder-probe", version: "1.0.0" }));
		expect(packageManager(piDir).getInstalledPath("npm:castro-folder-probe", "user")).toBe(installed);
	});
});

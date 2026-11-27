// The language servers you add for file types Castro does not configure, installed by mason (ADR-0018) from the
// registry release Castro's tool lockfile pins, which Castro downloads and checks itself. Each lives in a mason root
// of its own, ~/.castro/tools/mason/<package>@<version>, at the version that registry names, so it updates with
// Castro and goes back with a rollback.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lock } from "proper-lockfile";
import { downloadVerified } from "../../setup/runtimes.ts";
import { neovimEnvironment, neovimInit } from "../neovim-environment.ts";
import { runNeovim } from "../plugins.ts";
import type { ToolLockfile } from "./lockfile.ts";
import { makeStagingFolder } from "./staging.ts";

export interface MasonInstaller {
	/** ~/.castro/tools. */
	toolsDir: string;
	/** Castro's Neovim and the configuration it runs mason with. */
	neovim: string;
	configHome: string;
	plugins: string;
	/** Castro's own Node, which npm packages install and run on. */
	node: string;
	log?: (line: string) => void;
}

/** A package of mason's registry, as much of it as Castro reads. */
export interface RegistryPackage {
	name: string;
	source: { id: string };
	categories?: string[];
	languages?: string[];
	neovim?: { lspconfig?: string };
}

/** What marks a mason root as completely installed; mason links its programs by absolute path, so roots are never moved. */
const COMPLETE = ".castro-installed";

/** The registry release, checked against the tool lockfile, laid out as mason keeps a GitHub registry it installed. */
export async function ensureRegistry(installer: MasonInstaller, registry: ToolLockfile["registry"]): Promise<string> {
	const root = join(installer.toolsDir, "mason-registry", registry.tag);
	const dir = join(root, "registries", "github", "mason-org", "mason-registry");
	if (existsSync(join(dir, "info.json"))) return root;
	mkdirSync(installer.toolsDir, { recursive: true });
	const staging = makeStagingFolder(installer.toolsDir);
	try {
		const archive = join(staging, "registry.json.zip");
		await downloadVerified(registry.url, archive, registry.sha256);
		const stagedDir = join(staging, "root", "registries", "github", "mason-org", "mason-registry");
		mkdirSync(stagedDir, { recursive: true });
		const unzip = spawnSync("/usr/bin/unzip", ["-p", archive, "registry.json"], { maxBuffer: 1 << 28 });
		if (unzip.status !== 0) throw new Error(`Could not unpack mason's registry ${registry.tag}: ${unzip.stderr}`);
		writeFileSync(join(stagedDir, "registry.json"), unzip.stdout);
		// What mason writes when it installs a registry release itself, so it sees this one as installed.
		writeFileSync(
			join(stagedDir, "info.json"),
			JSON.stringify({ checksums: {}, version: registry.tag, download_timestamp: Math.floor(Date.now() / 1000) }),
		);
		mkdirSync(dirname(root), { recursive: true });
		try {
			renameSync(join(staging, "root"), root);
		} catch (error) {
			// Another editor server put the same release there first.
			if (!existsSync(join(dir, "info.json"))) throw error;
		}
		return root;
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** The registry's packages, in a registry release ensureRegistry put in place. */
export function registryFile(registryRoot: string): string {
	return join(registryRoot, "registries", "github", "mason-org", "mason-registry", "registry.json");
}

export function readRegistry(registryRoot: string): RegistryPackage[] {
	return JSON.parse(readFileSync(registryFile(registryRoot), "utf8")) as RegistryPackage[];
}

/** The version a registry names for a package, from its source, such as pkg:github/tamasfe/taplo@0.10.0. */
export function packageVersion(pkg: RegistryPackage): string {
	const at = pkg.source.id.lastIndexOf("@");
	if (at === -1) throw new Error(`mason's registry names no version for ${pkg.name}`);
	return pkg.source.id.slice(at + 1);
}

/** Installs a package of the pinned registry with mason unless it is installed, and returns its mason root. */
export async function ensureMasonTool(
	installer: MasonInstaller,
	registry: ToolLockfile["registry"],
	name: string,
): Promise<string> {
	const registryRoot = await ensureRegistry(installer, registry);
	const pkg = readRegistry(registryRoot).find((candidate) => candidate.name === name);
	if (!pkg) throw new Error(`mason's registry ${registry.tag} has no ${name}`);
	const root = join(installer.toolsDir, "mason", `${name}@${packageVersion(pkg)}`);
	if (isComplete(root, pkg)) return root;
	mkdirSync(dirname(root), { recursive: true });
	const release = await lock(dirname(root), {
		lockfilePath: `${root}.lock`,
		stale: 60_000,
		retries: { retries: 3000, minTimeout: 200, maxTimeout: 1000 },
	});
	try {
		if (isComplete(root, pkg)) return root;
		installer.log?.(`Installing ${name} ${packageVersion(pkg)} with mason`);
		rmSync(root, { recursive: true, force: true });
		mkdirSync(root, { recursive: true });
		symlinkSync(join(registryRoot, "registries"), join(root, "registries"));
		const work = makeStagingFolder(installer.toolsDir);
		try {
			const folders = {
				configHome: installer.configHome,
				plugins: installer.plugins,
				editorHome: join(work, "editor"),
			};
			// npm packages install with Castro's own npm, and the PATH is how mason finds it.
			const env = { ...process.env, PATH: `${dirname(installer.node)}:${process.env.PATH ?? ""}` };
			await runNeovim(
				installer.neovim,
				neovimEnvironment(env, folders, "install-mason", { package: name, masonRoot: root, registry: registry.tag }),
				{
					args: ["--headless", "-u", neovimInit(installer.configHome)],
					timeoutMs: 30 * 60_000,
					what: `Installing ${name}`,
				},
			);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
		writeFileSync(join(root, COMPLETE), "");
		return root;
	} finally {
		await release();
	}
}

/**
 * Whether a mason root holds a complete install that still runs: a package mason installed into a Python virtual
 * environment stops running when the Python it was made with is removed, as an upgrade of Homebrew's does.
 */
function isComplete(root: string, pkg: RegistryPackage): boolean {
	if (!existsSync(join(root, COMPLETE))) return false;
	if (!pkg.source.id.startsWith("pkg:pypi/")) return true;
	const python = join(root, "packages", pkg.name, "venv", "bin", "python");
	return spawnSync(python, ["--version"]).status === 0;
}

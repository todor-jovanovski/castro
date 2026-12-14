// Castro's tool lockfile, nvim/castro-tools-lock.json, which npm run lock-tools writes (ADR-0018): every tool Castro
// configures, every Tree-sitter parser's source and every file a plugin downloads for itself, each pinned to the
// byte, and the mason registry the language servers you add come from.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PLATFORMS, type Platform } from "../../setup/runtimes.ts";

export interface PinnedFile {
	url: string;
	sha256: string;
}

/**
 * A program a tool provides, by its path in the tool's folder; Node programs run on Castro's own Node, and .NET
 * assemblies on your dotnet.
 */
export interface ToolCommand {
	path: string;
	runtime?: "node" | "dotnet";
}

/** An archive, or a single gzipped program, whose `root` folder becomes the tool's folder. */
export interface ArchiveFile extends PinnedFile {
	format: "tar.gz" | "zip" | "gz";
	/** For tar.gz and zip, the folder inside the archive that is the tool; for gz, the program's file name. */
	root: string;
	/**
	 * The release this Mac's file comes from, where it is not the tool's version, since the tool's newest release has no
	 * build for it: netcoredbg publishes none for Intel Macs since 3.2.
	 */
	version?: string;
}

export interface ArchiveTool {
	source: "archive";
	version: string;
	commands: Record<string, ToolCommand>;
	files: Record<Platform, ArchiveFile>;
	/**
	 * A folder of Castro's package, relative to it, whose files go over the tool's as it installs, as Castro's build of
	 * two of Meteor's assemblies does; the tool then installs once per version of those files.
	 */
	overlay?: string;
}

/** An npm package, installed with npm ci from the lockfile npm wrote for it, so its dependencies cannot drift. */
export interface NpmTool {
	source: "npm";
	version: string;
	package: string;
	commands: Record<string, ToolCommand>;
	packageLock: unknown;
}

/**
 * A Go program that publishes no builds, built with your go from its module at the pinned version, which go checks
 * against Go's checksum database, as Delve is.
 */
export interface GoTool {
	source: "go";
	version: string;
	/** The package go install builds, as github.com/go-delve/delve/cmd/dlv. */
	package: string;
	commands: Record<string, ToolCommand>;
}

export type LockedTool = ArchiveTool | NpmTool | GoTool;

/** A parser's source, as nvim-treesitter's pinned revision names it, with the hash of its archive. */
export interface LockedParser extends PinnedFile {
	revision: string;
}

/** A file a plugin would download for itself, placed at its path in the plugin's folder instead. */
export interface PluginFile {
	path: string;
	files: Record<Platform, PinnedFile>;
}

export interface ToolLockfile {
	/** The mason registry release the language servers you add come from. */
	registry: { tag: string } & PinnedFile;
	tools: Record<string, LockedTool>;
	parsers: Record<string, LockedParser>;
	pluginFiles: Record<string, PluginFile>;
}

/** The tool lockfile, inside a config home. */
export function toolLockfilePath(configHome: string): string {
	return join(configHome, "nvim", "castro-tools-lock.json");
}

export function readToolLockfile(configHome: string): ToolLockfile {
	const path = toolLockfilePath(configHome);
	const lockfile = JSON.parse(readFileSync(path, "utf8")) as ToolLockfile;
	const problem = lockfileProblem(lockfile);
	if (problem) throw new Error(`${path} is not a valid tool lockfile: ${problem}`);
	return lockfile;
}

/** The version of a locked tool that a Mac installs. */
export function toolVersion(tool: LockedTool, platform: Platform): string {
	return (tool.source === "archive" && tool.files[platform].version) || tool.version;
}

/**
 * The folder a locked tool is installed in, under ~/.castro/tools: its name and version, and a hash of its lock entry,
 * so a tool locked again at the same version with other files never reuses the earlier install.
 */
export function toolFolderName(name: string, tool: LockedTool): string {
	return `${name}@${tool.version}+${createHash("sha256").update(JSON.stringify(tool)).digest("hex").slice(0, 8)}`;
}

const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GO_PACKAGE = /^[a-z0-9.-]+(\/[A-Za-z0-9._~-]+)+$/;

function pinnedFileProblem(file: PinnedFile | undefined): string | undefined {
	if (!file || typeof file.url !== "string" || !/^https:\/\//.test(file.url)) return "a file without an https URL";
	if (typeof file.sha256 !== "string" || !SHA256.test(file.sha256)) return `${file.url} without a SHA-256`;
	return undefined;
}

function relativePathProblem(path: unknown): string | undefined {
	if (typeof path !== "string" || path === "" || path.startsWith("/") || path.split("/").includes("..")) {
		return `the path ${String(path)} leaves its folder`;
	}
	return undefined;
}

function lockfileProblem(lockfile: ToolLockfile): string | undefined {
	if (typeof lockfile !== "object" || lockfile === null) return "it is not an object";
	const { registry, tools, parsers, pluginFiles } = lockfile;
	if (typeof registry?.tag !== "string") return "no mason registry";
	const registryProblem = pinnedFileProblem(registry);
	if (registryProblem) return registryProblem;
	for (const [name, tool] of Object.entries(tools ?? {})) {
		if (!SAFE_NAME.test(name) || typeof tool.version !== "string" || !SAFE_NAME.test(tool.version)) {
			return `the tool ${name} has no valid name and version`;
		}
		for (const command of Object.values(tool.commands ?? {})) {
			const problem = relativePathProblem(command.path);
			if (problem) return `${name}: ${problem}`;
		}
		if (tool.source === "archive") {
			if (tool.overlay !== undefined) {
				const problem = relativePathProblem(tool.overlay);
				if (problem) return `${name}'s overlay: ${problem}`;
			}
			for (const platform of PLATFORMS) {
				const file = tool.files?.[platform];
				const problem = pinnedFileProblem(file) ?? relativePathProblem(file?.root);
				if (problem) return `${name} for ${platform}: ${problem}`;
				if (file?.version !== undefined && (typeof file.version !== "string" || !SAFE_NAME.test(file.version))) {
					return `${name} for ${platform}: an invalid version`;
				}
			}
		} else if (tool.source === "npm") {
			if (typeof tool.package !== "string" || typeof tool.packageLock !== "object") return `${name} has no npm lock`;
		} else if (tool.source === "go") {
			if (typeof tool.package !== "string" || !GO_PACKAGE.test(tool.package)) return `${name} has no valid Go package`;
		} else {
			return `${name} has an unknown source`;
		}
	}
	for (const [name, parser] of Object.entries(parsers ?? {})) {
		const problem = pinnedFileProblem(parser);
		if (problem || !SAFE_NAME.test(name)) return `the parser ${name}: ${problem ?? "an invalid name"}`;
	}
	for (const [plugin, entry] of Object.entries(pluginFiles ?? {})) {
		const pathProblem = relativePathProblem(entry.path);
		if (pathProblem) return `${plugin}: ${pathProblem}`;
		for (const platform of PLATFORMS) {
			const problem = pinnedFileProblem(entry.files?.[platform]);
			if (problem) return `${plugin} for ${platform}: ${problem}`;
		}
	}
	return undefined;
}

// Castro's own installer for the tools it configures (ADR-0018): each is downloaded from where the tool lockfile
// says, checked against its hash, and installed into ~/.castro/tools/<name>@<version>+<hash> in staging first, under
// a lock, so two editor servers never install the same tool twice and a folder there is always a complete install.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { lock } from "proper-lockfile";
import { currentPlatform, downloadVerified, type Platform } from "../../setup/runtimes.ts";
import {
	type ArchiveTool,
	type GoTool,
	type LockedTool,
	type NpmTool,
	toolFolderName,
	toolVersion,
} from "./lockfile.ts";
import { makeStagingFolder } from "./staging.ts";

export interface ToolInstaller {
	/** ~/.castro/tools. */
	toolsDir: string;
	/** The installed version's folder, which holds the files a tool's overlay names. */
	configHome?: string;
	/** Castro's own Node, whose npm installs npm tools. */
	node: string;
	platform?: Platform;
	log?: (line: string) => void;
}

/**
 * Installs a locked tool unless it is installed, and returns its folder: with an overlay, a copy of the tool's own
 * folder with the overlay's files over it, one for each version of those files.
 */
export async function ensureTool(installer: ToolInstaller, name: string, tool: LockedTool): Promise<string> {
	const folder = await ensureLockedTool(installer, name, tool);
	if (tool.source !== "archive" || !tool.overlay) return folder;
	if (!installer.configHome) throw new Error(`${name} needs the files of Castro's package that go over it`);
	return ensureOverlaid(installer.toolsDir, folder, join(installer.configHome, tool.overlay));
}

/** Runs fn under the lock of a folder of toolsDir to make the folder, unless it is there, and returns the folder. */
async function underLock(toolsDir: string, folder: string, fn: () => Promise<void>): Promise<string> {
	if (existsSync(folder)) return folder;
	mkdirSync(toolsDir, { recursive: true });
	const release = await lock(toolsDir, {
		lockfilePath: `${folder}.lock`,
		// The lock is kept fresh from the event loop, which extracting an archive blocks for a few seconds.
		stale: 60_000,
		// Another editor server may be downloading the same tool; wait for it rather than download it again.
		retries: { retries: 3000, minTimeout: 200, maxTimeout: 1000 },
	});
	try {
		if (!existsSync(folder)) await fn();
		return folder;
	} finally {
		await release();
	}
}

/** A copy of a tool's folder with an overlay's files over it, named after the tool's and a hash of those files. */
function ensureOverlaid(toolsDir: string, base: string, overlay: string): Promise<string> {
	const files = readdirSync(overlay).sort();
	const hash = createHash("sha256");
	for (const file of files) hash.update(`${file}\0`).update(readFileSync(join(overlay, file)));
	const folder = `${base}+${hash.digest("hex").slice(0, 8)}`;
	return underLock(toolsDir, folder, async () => {
		const staging = makeStagingFolder(toolsDir);
		try {
			const copy = join(staging, "tool");
			// A clone where the file system can make one (APFS), and a copy elsewhere.
			cpSync(base, copy, { recursive: true, mode: constants.COPYFILE_FICLONE });
			for (const file of files) copyFileSync(join(overlay, file), join(copy, file));
			renameSync(copy, folder);
		} finally {
			rmSync(staging, { recursive: true, force: true });
		}
	});
}

function ensureLockedTool(installer: ToolInstaller, name: string, tool: LockedTool): Promise<string> {
	const folder = join(installer.toolsDir, toolFolderName(name, tool));
	return underLock(installer.toolsDir, folder, async () => {
		const platform = installer.platform ?? currentPlatform();
		const version = toolVersion(tool, platform);
		installer.log?.(`Installing ${name} ${version}`);
		const staging = makeStagingFolder(installer.toolsDir);
		try {
			const installed =
				tool.source === "archive"
					? await installArchive(tool, staging, platform)
					: tool.source === "npm"
						? installNpm(tool, staging, installer.node)
						: installGo(tool, staging);
			for (const command of Object.values(tool.commands)) {
				const path = join(installed, command.path);
				if (!existsSync(path)) throw new Error(`${name} ${version} has no ${command.path}`);
				if (!command.runtime) chmodSync(path, 0o755);
			}
			renameSync(installed, folder);
		} finally {
			rmSync(staging, { recursive: true, force: true });
		}
	});
}

async function installArchive(tool: ArchiveTool, staging: string, platform: Platform): Promise<string> {
	const file = tool.files[platform];
	const archive = join(staging, "download");
	await downloadVerified(file.url, archive, file.sha256);
	const extracted = join(staging, "extracted");
	mkdirSync(extracted);
	if (file.format === "gz") {
		const program = spawnSync("/usr/bin/gunzip", ["-c", archive], { maxBuffer: 1 << 30 });
		if (program.status !== 0) throw new Error(`Could not extract ${file.url}: ${program.stderr}`);
		writeFileSync(join(extracted, file.root), program.stdout);
		return extracted;
	}
	const command =
		file.format === "tar.gz"
			? spawnSync("/usr/bin/tar", ["-xzf", archive, "-C", extracted], { encoding: "utf8" })
			: spawnSync("/usr/bin/unzip", ["-q", archive, "-d", extracted], { encoding: "utf8" });
	if (command.status !== 0) throw new Error(`Could not extract ${file.url}: ${command.stderr}`);
	const root = join(extracted, file.root);
	if (!existsSync(root)) throw new Error(`${file.url} has no ${file.root}`);
	// Zip files, such as NuGet's packages, keep no Unix permissions, and a tool can start programs of its own besides
	// its commands, as Roslyn's daemon does.
	if (file.format === "zip") markProgramsExecutable(root);
	// Node takes a script for a module of the kind the nearest package.json above it names, which outside the tool's own
	// folder is anyone's, as a checkout's with "type": "module" is for a tools folder inside it. js-debug's archive has
	// none of its own, and its scripts are CommonJS.
	const runsOnNode = Object.values(tool.commands).some((command) => command.runtime === "node");
	if (runsOnNode && !existsSync(join(root, "package.json"))) {
		writeFileSync(join(root, "package.json"), `${JSON.stringify({ type: "commonjs" })}\n`);
	}
	return root;
}

/** Makes every macOS program in a folder executable. */
function markProgramsExecutable(dir: string): void {
	for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		const header = Buffer.alloc(4);
		const fd = openSync(path, "r");
		try {
			readSync(fd, header, 0, 4, 0);
		} finally {
			closeSync(fd);
		}
		if (MACH_O_MAGIC.has(header.readUInt32BE(0))) chmodSync(path, 0o755);
	}
}

/** The first four bytes of a Mach-O file, 64- and 32-bit in either byte order, and of a universal one. */
const MACH_O_MAGIC = new Set([0xfeedfacf, 0xcffaedfe, 0xfeedface, 0xcefaedfe, 0xcafebabe]);

function installNpm(tool: NpmTool, staging: string, node: string): string {
	const dir = join(staging, "package");
	mkdirSync(dir);
	writeFileSync(join(dir, "package.json"), `${JSON.stringify(npmManifest(tool.package, tool.version), null, "\t")}\n`);
	writeFileSync(join(dir, "package-lock.json"), `${JSON.stringify(tool.packageLock, null, "\t")}\n`);
	// npm ci installs exactly what the lockfile pins, checking every package's integrity; nothing runs install scripts.
	const npm = spawnSync(node, [npmCli(node), "ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, PATH: `${dirname(node)}:${process.env.PATH ?? ""}` },
	});
	if (npm.status !== 0) throw new Error(`Could not install ${tool.package} ${tool.version}:\n${npm.stderr}`);
	return dir;
}

/**
 * Builds a Go program with your go at its pinned version, into the tool's folder. go checks the module against Go's
 * checksum database, which settings for private modules could skip, so those are left out, as is GOFLAGS, which may
 * name a vendor folder of the project's.
 */
function installGo(tool: GoTool, staging: string): string {
	const dir = join(staging, "bin");
	mkdirSync(dir);
	const go = spawnSync("go", ["install", `${tool.package}@v${tool.version}`], {
		cwd: staging,
		encoding: "utf8",
		env: {
			...process.env,
			GOBIN: dir,
			GOFLAGS: "",
			GOWORK: "off",
			GOPRIVATE: "",
			GONOSUMDB: "",
			GONOSUMCHECK: "",
			GOINSECURE: "",
		},
	});
	if (go.error) throw new Error(`${tool.package} is built with Go, which is not installed: ${go.error.message}`);
	if (go.status !== 0) throw new Error(`Could not build ${tool.package} ${tool.version}:\n${go.stderr}`);
	return dir;
}

/** The package.json an npm tool is installed from. */
export function npmManifest(name: string, version: string): object {
	return { name: "castro-tool", private: true, dependencies: { [name]: version } };
}

/** npm, as it ships with a Node from nodejs.org. */
export function npmCli(node: string): string {
	return join(dirname(node), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}

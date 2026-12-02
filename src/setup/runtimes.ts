// The programs every Castro build pins and runs by full path, never from the PATH: its own Node (ADR-0016) and its
// own Neovim (ADR-0017). Each is downloaded from its project's releases, or the mirror in its environment variable,
// checked against the SHA-256 its Castro build pinned, and kept under ~/.castro/install for every version that runs it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { EnvHttpProxyAgent, fetch } from "undici";

/** The Macs Castro runs on, named as Node names its builds. */
export type Platform = "darwin-arm64" | "darwin-x64";

export const PLATFORMS: readonly Platform[] = ["darwin-arm64", "darwin-x64"];

/** One exact version of a runtime, with the SHA-256 of each of its macOS downloads. */
export interface RuntimePin {
	version: string;
	downloads: Record<Platform, { file: string; sha256: string }>;
}

export interface Runtime {
	/** As people know it, for messages. */
	name: string;
	/** Its folder under ~/.castro/install, and the link to it in each installed version. */
	dir: string;
	defaultMirror: string;
	mirrorVariable: string;
	/** Its release's file for a platform; the archive holds one folder named like it without its extension. */
	file(version: string, platform: Platform): string;
	/** Its program, relative to that folder. */
	program: string;
	/** What its program prints first for --version. */
	versionLine(version: string): string;
}

export const NODE: Runtime = {
	name: "Node",
	dir: "node",
	defaultMirror: "https://nodejs.org/dist",
	mirrorVariable: "CASTRO_NODE_MIRROR",
	file: (version, platform) => `node-v${version}-${platform}.tar.xz`,
	program: join("bin", "node"),
	versionLine: (version) => `v${version}`,
};

export const NEOVIM: Runtime = {
	name: "Neovim",
	dir: "neovim",
	defaultMirror: "https://github.com/neovim/neovim/releases/download",
	mirrorVariable: "CASTRO_NEOVIM_MIRROR",
	file: (_version, platform) => `nvim-macos-${platform === "darwin-arm64" ? "arm64" : "x86_64"}.tar.gz`,
	program: join("bin", "nvim"),
	versionLine: (version) => `NVIM v${version}`,
};

/** Whether a value is a pin of this runtime, with each platform's file named as its releases name it. */
export function isRuntimePin(runtime: Runtime, value: unknown): value is RuntimePin {
	if (typeof value !== "object" || value === null) return false;
	const { version, downloads } = value as Partial<RuntimePin>;
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return false;
	if (typeof downloads !== "object" || downloads === null) return false;
	return PLATFORMS.every((platform) => {
		const download = downloads[platform];
		return (
			download?.file === runtime.file(version, platform) &&
			typeof download.sha256 === "string" &&
			/^[0-9a-f]{64}$/.test(download.sha256)
		);
	});
}

/** The build for this Mac; on Apple silicon the native one, even when the caller runs under Rosetta. */
export function currentPlatform(): Platform {
	if (platform() !== "darwin") throw new Error("Castro runs on macOS only");
	if (arch() === "arm64") return "darwin-arm64";
	const appleSilicon = spawnSync("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" });
	return appleSilicon.stdout?.trim() === "1" ? "darwin-arm64" : "darwin-x64";
}

/** The folder under ~/.castro/install/<runtime> holding one build of it. */
export function runtimeInstallName(pin: RuntimePin, platform: Platform): string {
	return `${pin.version}-${platform}`;
}

/** The folder an archive of this runtime extracts to. */
export function extractedFolder(file: string): string {
	return file.replace(/\.tar\.(xz|gz)$/, "");
}

export interface EnsureRuntimeOptions {
	platform?: Platform;
	/** Where the runtime's releases are, laid out as <mirror>/v<version>/<file>; an https:, http: or file: URL. */
	mirror?: string;
	log?: (line: string) => void;
}

/**
 * Installs the pinned build of a runtime into dir/<version>-<platform> unless it already is, and returns that name.
 * It is extracted in staging and moved into place once it runs, so dir only ever holds complete builds.
 * The caller holds the install lock.
 */
export async function ensureRuntime(
	runtime: Runtime,
	pin: RuntimePin,
	dir: string,
	stagingDir: string,
	options: EnsureRuntimeOptions = {},
): Promise<string> {
	const platform = options.platform ?? currentPlatform();
	const name = runtimeInstallName(pin, platform);
	const target = join(dir, name);
	if (existsSync(join(target, runtime.program))) return name;

	const { file, sha256 } = pin.downloads[platform];
	const mirror = (options.mirror ?? process.env[runtime.mirrorVariable] ?? runtime.defaultMirror).replace(/\/+$/, "");
	const url = `${mirror}/v${pin.version}/${file}`;
	// install.sh hands Castro the Node it has just downloaded, from a file: mirror.
	options.log?.(
		url.startsWith("file:")
			? `Installing ${runtime.name} ${pin.version} for ${platform} from ${fileURLToPath(url)}`
			: `Downloading ${runtime.name} ${pin.version} for ${platform} from ${url}`,
	);

	mkdirSync(stagingDir, { recursive: true });
	const staging = mkdtempSync(join(stagingDir, `${runtime.dir}-`));
	try {
		const archive = join(staging, file);
		await downloadVerified(url, archive, sha256);
		const tar = spawnSync("/usr/bin/tar", ["-xf", archive, "-C", staging], { encoding: "utf8" });
		if (tar.status !== 0) throw new Error(`Could not extract ${file}: ${tar.stderr.trim() || tar.error?.message}`);
		const extracted = join(staging, extractedFolder(file));
		const version = spawnSync(join(extracted, runtime.program), ["--version"], { encoding: "utf8" });
		if (version.stdout?.split("\n")[0]?.trim() !== runtime.versionLine(pin.version)) {
			throw new Error(
				`The ${runtime.name} in ${file} does not run here: ${version.stderr?.trim() || version.error?.message}`,
			);
		}
		mkdirSync(dir, { recursive: true });
		renameSync(extracted, target);
		return name;
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** Saves url to path, and fails, leaving no file, unless it has the expected SHA-256. */
export async function downloadVerified(url: string, path: string, sha256: string): Promise<void> {
	const actual = await download(url, path);
	if (actual === sha256) return;
	rmSync(path, { force: true });
	throw new Error(`${url} has SHA-256 ${actual}, not the ${sha256} this Castro build pinned; it was not installed`);
}

/** Saves url to path and returns its SHA-256 in hex. */
export async function download(url: string, path: string): Promise<string> {
	const hash = createHash("sha256");
	const hashing = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			hash.update(chunk);
			done(null, chunk);
		},
	});
	await pipeline(await openDownload(url), hashing, createWriteStream(path));
	return hash.digest("hex");
}

/** What failed, with the cause a failed fetch hides behind "fetch failed". */
export function reason(error: unknown): string {
	const { message, cause } = error as Error & { cause?: unknown };
	if (error instanceof Error && error.name === "TimeoutError") return "it did not answer in time";
	const detail = cause instanceof Error ? cause.message : undefined;
	return detail && detail !== message ? `${message} (${detail})` : message;
}

async function openDownload(url: string): Promise<Readable> {
	if (url.startsWith("file:")) return createReadStream(fileURLToPath(url));
	// HTTP_PROXY, HTTPS_PROXY and NO_PROXY, as pi's own requests use them.
	const response = await fetch(url, { dispatcher: new EnvHttpProxyAgent() }).catch((error: unknown) => {
		throw new Error(`Could not download ${url}: ${reason(error)}`);
	});
	if (!response.ok || !response.body) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
	return Readable.fromWeb(response.body);
}
